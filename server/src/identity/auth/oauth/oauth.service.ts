import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { OAuthProviderId, OAuthProviderInfo } from '@devdesigner/shared';
import { AuthService } from '../auth.service';
import { OAUTH_PROVIDERS, isOAuthProviderId, type OAuthProviderSpec } from './oauth-providers';

/** How long the provider round trip may take (state cookie lifetime). */
export const OAUTH_STATE_TTL_MS = 10 * 60_000;
/** How long the one-time sign-in code handed to the client lives. */
const EXCHANGE_CODE_TTL_MS = 60_000;
/** How long a "confirm your password to link" code lives (the user has to type). */
const LINK_CODE_TTL_MS = 10 * 60_000;
/** The client's nonce hash: hex SHA-256. */
export const OAUTH_NONCE_HASH = /^[0-9a-f]{64}$/;

export interface OAuthStart {
  url: string;
  /** Goes into the short-lived state cookie: `<state>.<pkce verifier>.<nonce hash>`. */
  cookie: string;
}

/** A one-time code handed back to the client after the provider round trip. */
export interface OAuthCode {
  kind: 'session' | 'link';
  userId: string;
  /** For `link`: the provider identity to attach once the password is confirmed. */
  provider?: 'google' | 'github';
  providerId?: string;
  /** SHA-256 of the nonce the starting browser kept; redeeming needs the nonce. */
  nonceHash: string;
  expires: number;
}

const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');

const b64url = (buf: Buffer): string => buf.toString('base64url');

/**
 * Third-party sign-in (Google, GitHub) with the authorization-code flow + PKCE.
 * The callback never sets the session cookie itself: it sends the browser to the
 * client with a one-time code, and the client trades it at POST
 * /auth/oauth/exchange, so the session cookie is set from the client's context
 * exactly like a password login (keeps cross-site, partitioned-cookie deployments
 * working). Codes live in memory (single replica, like the rest of the auth state).
 *
 * Login CSRF (security round 2, AZ-6): the client starts the flow with the SHA-256
 * of a random nonce it keeps in sessionStorage; the code it gets back is only
 * redeemable with that nonce, so a code minted for an attacker's account cannot be
 * planted in a victim's browser.
 */
@Injectable()
export class OAuthService {
  private readonly logger = new Logger(OAuthService.name);
  private readonly codes = new Map<string, OAuthCode>();
  /** Swappable in tests. */
  fetchFn: typeof fetch = (input, init) => fetch(input, init);

  constructor(
    private readonly config: ConfigService,
    private readonly auth: AuthService,
  ) {}

  /** Providers with both a client id and secret configured. */
  providers(): OAuthProviderInfo[] {
    return Object.values(OAUTH_PROVIDERS)
      .filter((p) => this.credentials(p.id) !== null)
      .map((p) => ({ id: p.id, name: p.name }));
  }

  start(providerId: string, nonceHash: string): OAuthStart {
    const { spec, clientId } = this.require(providerId);
    if (!OAUTH_NONCE_HASH.test(nonceHash)) throw new BadRequestException('Sign-in could not start. Reload the page and try again.');
    const state = b64url(randomBytes(24));
    const verifier = b64url(randomBytes(32));
    const challenge = b64url(createHash('sha256').update(verifier).digest());
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: this.callbackUrl(spec.id),
      response_type: 'code',
      scope: spec.scope,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    if (spec.id === 'google') params.set('prompt', 'select_account');
    return { url: `${spec.authorizeUrl}?${params.toString()}`, cookie: `${state}.${verifier}.${nonceHash}` };
  }

  /**
   * Finish the provider round trip and return the client URL to send the browser
   * to: `?oauth_code=` on success, `?oauth_link=&oauth_provider=` when a password
   * account must confirm before linking, `?oauth_error=` otherwise.
   */
  async callback(
    providerId: string,
    query: { code?: string; state?: string; error?: string },
    stateCookie: string | null,
  ): Promise<string> {
    const { spec, clientId, clientSecret } = this.require(providerId);
    if (query.error) return this.clientUrl({ oauth_error: 'cancelled' });
    const [expectedState, verifier, nonceHash] = (stateCookie ?? '').split('.');
    if (
      !query.code ||
      !query.state ||
      !expectedState ||
      !verifier ||
      !nonceHash ||
      !OAUTH_NONCE_HASH.test(nonceHash) ||
      query.state !== expectedState
    ) {
      return this.clientUrl({ oauth_error: 'state' });
    }
    try {
      const accessToken = await this.exchangeProviderCode(
        spec,
        clientId,
        clientSecret,
        query.code,
        verifier,
      );
      const profile = await spec.profile(accessToken, this.fetchFn);
      const outcome = await this.auth.oauthSession(spec.id, profile);
      if ('user' in outcome) {
        return this.clientUrl({ oauth_code: this.issueCode({ kind: 'session', userId: outcome.user.id, nonceHash }) });
      }
      const code = this.issueCode({
        kind: 'link',
        userId: outcome.linkUserId,
        provider: outcome.provider,
        providerId: outcome.providerId,
        nonceHash,
      });
      return this.clientUrl({ oauth_link: code, oauth_provider: spec.id });
    } catch (err) {
      this.logger.warn({ err, provider: spec.id }, 'OAuth sign-in failed');
      return this.clientUrl({ oauth_error: 'failed' });
    }
  }

  /**
   * Trade a one-time sign-in code (and the nonce of the browser that started the
   * flow) for the user id it was issued for; null when unknown, expired, or the
   * nonce does not match. Used up either way.
   */
  redeem(code: string, nonce: string): string | null {
    const entry = this.codes.get(code);
    if (!entry || entry.kind !== 'session') return null;
    this.codes.delete(code);
    if (entry.expires <= Date.now()) return null;
    return nonceMatches(nonce, entry.nonceHash) ? entry.userId : null;
  }

  /** A live link code for this browser (not used up: a wrong password may be retried). */
  linkCode(code: string, nonce: string): OAuthCode | null {
    const entry = this.codes.get(code);
    if (!entry || entry.kind !== 'link') return null;
    if (entry.expires <= Date.now()) {
      this.codes.delete(code);
      return null;
    }
    return nonceMatches(nonce, entry.nonceHash) ? entry : null;
  }

  /** Use up a link code once the account was linked. */
  consume(code: string): void {
    this.codes.delete(code);
  }

  callbackUrl(id: OAuthProviderId): string {
    const base = String(this.config.get<string>('PUBLIC_API_URL', 'http://localhost:3000/api'));
    return `${base.replace(/\/$/, '')}/auth/oauth/${id}/callback`;
  }

  private issueCode(entry: Omit<OAuthCode, 'expires'>): string {
    const now = Date.now();
    for (const [key, old] of this.codes) if (old.expires <= now) this.codes.delete(key);
    const code = b64url(randomBytes(32));
    const ttl = entry.kind === 'link' ? LINK_CODE_TTL_MS : EXCHANGE_CODE_TTL_MS;
    this.codes.set(code, { ...entry, expires: now + ttl });
    return code;
  }

  private async exchangeProviderCode(
    spec: OAuthProviderSpec,
    clientId: string,
    clientSecret: string,
    code: string,
    verifier: string,
  ): Promise<string> {
    const res = await this.fetchFn(spec.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: this.callbackUrl(spec.id),
        client_id: clientId,
        client_secret: clientSecret,
        code_verifier: verifier,
      }).toString(),
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
    if (!res.ok || !body.access_token) {
      throw new Error(`Token exchange failed (${res.status} ${body.error ?? ''})`);
    }
    return body.access_token;
  }

  private require(providerId: string): {
    spec: OAuthProviderSpec;
    clientId: string;
    clientSecret: string;
  } {
    if (!isOAuthProviderId(providerId)) throw new NotFoundException();
    const creds = this.credentials(providerId);
    if (!creds) {
      throw new BadRequestException(`${OAUTH_PROVIDERS[providerId].name} sign-in is not configured.`);
    }
    return { spec: OAUTH_PROVIDERS[providerId], ...creds };
  }

  private credentials(id: OAuthProviderId): { clientId: string; clientSecret: string } | null {
    const prefix = id.toUpperCase();
    const clientId = String(this.config.get<string>(`${prefix}_CLIENT_ID`) ?? '');
    const clientSecret = String(this.config.get<string>(`${prefix}_CLIENT_SECRET`) ?? '');
    return clientId && clientSecret ? { clientId, clientSecret } : null;
  }

  private clientUrl(params: Record<string, string>): string {
    const base = String(this.config.get<string>('PUBLIC_APP_URL', 'http://localhost:4242'));
    return `${base.replace(/\/$/, '')}/?${new URLSearchParams(params).toString()}`;
  }
}

function nonceMatches(nonce: string, expectedHash: string): boolean {
  if (typeof nonce !== 'string' || nonce.length < 16 || nonce.length > 200) return false;
  const a = Buffer.from(sha256Hex(nonce));
  const b = Buffer.from(expectedHash);
  return a.length === b.length && timingSafeEqual(a, b);
}
