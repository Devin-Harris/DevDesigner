import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { CurrentUserResponse, PasswordResetInfo } from '@devdesigner/shared';
import { track } from '../../platform/analytics/track';
import { MailService } from '../../platform/mail/mail.service';
import { ApiTokenService } from './api-token.service';
import { AuthService, normalizeEmail } from './auth.service';
import { resetMail } from './password-reset.mail';
import { User } from './user.entity';

/** How long a link works. */
export const RESET_TTL_MS = 60 * 60_000;
/** At most this many mails to one address per hour, and never two within a minute. */
const MAX_PER_HOUR = 4;
const MIN_GAP_MS = 60_000;
const HOUR_MS = 60 * 60_000;
const MAX_TRACKED = 10_000;

/**
 * "Forgot password". The link holds a signed statement ("this account may set a password until
 * then") rather than a stored code: the signature covers the current password hash and session
 * version, so it stops working the moment either changes. That makes a link single-use, and
 * kills earlier links too, with nothing to store or clean up.
 *
 * Asking always looks the same from outside: whether an address has an account is never
 * revealed, by the answer or by how long it takes.
 */
@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);
  private readonly key: Buffer;
  private readonly appUrl: string;
  /** When mail last went to an address (in memory: production runs one replica). */
  private readonly sent = new Map<string, number[]>();

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly auth: AuthService,
    private readonly apiTokens: ApiTokenService,
    private readonly mail: MailService,
    config: ConfigService,
    @Optional() private readonly events?: EventEmitter2,
  ) {
    // A key of its own, so nothing signed for another purpose can pass as a reset link.
    const secret = config.get<string>('JWT_SECRET', '');
    this.key = Buffer.from(hkdfSync('sha256', secret, '', 'devdesigner:password-reset', 32));
    this.appUrl = config.get<string>('PUBLIC_APP_URL', 'http://localhost:4242').replace(/\/$/, '');
  }

  /** Whether this server can send the mail at all. */
  get available(): boolean {
    return this.mail.available;
  }

  /** Mail a link to the account with this address, if there is one. Never says which. */
  request(email: string): void {
    // Not awaited: the time taken would tell known addresses from unknown ones.
    void this.sendLink(normalizeEmail(email)).catch((err: unknown) =>
      this.logger.error({ err }, 'Could not send a password reset email'),
    );
  }

  private async sendLink(email: string): Promise<void> {
    if (!this.available || !this.mayMail(email)) return;
    const user = await this.users.findOne({ where: { email } });
    if (!user) return;
    track(this.events, 'auth.password_reset', { stage: 'asked' }, { principal: { userId: user.id } });
    // After the #, so it never reaches a server log or a Referer header.
    const link = `${this.appUrl}/reset-password#token=${this.sign(user, Date.now() + RESET_TTL_MS)}`;
    await this.mail.send(resetMail(email, link));
  }

  /** What the page behind a link needs to show; refused when the link no longer works. */
  async check(token: string): Promise<PasswordResetInfo> {
    const user = await this.userOf(token);
    return { email: user.email ?? '', apiTokens: (await this.apiTokens.list(user.id)).length };
  }

  /** Set the new password: every session ends, and the person who had the link is signed in. */
  async reset(
    token: string,
    password: string,
    opts: { revokeTokens: boolean; clientIp?: string },
  ): Promise<{ user: CurrentUserResponse; token: string }> {
    const user = await this.userOf(token);
    const session = await this.auth.resetPassword(user, password, opts.clientIp);
    // Somebody else used the link first.
    if (!session) throw expired();
    if (opts.revokeTokens) await this.apiTokens.revokeAll(user.id);
    track(this.events, 'auth.password_reset', { stage: 'done' }, { principal: { userId: user.id } });
    return session;
  }

  private async userOf(token: string): Promise<User> {
    const [id, until, mac] = token.split('.');
    const expires = parseInt(until ?? '', 36);
    if (!id || !mac || !Number.isFinite(expires) || expires < Date.now()) throw expired();
    const user = await this.users.findOne({ where: { id } });
    if (!user?.email || !same(mac, this.mac(user, expires))) throw expired();
    return user;
  }

  /** Public for tests. */
  sign(user: User, expires: number): string {
    return `${user.id}.${expires.toString(36)}.${this.mac(user, expires)}`;
  }

  private mac(user: User, expires: number): string {
    const says = JSON.stringify([user.id, expires, user.email, user.passwordHash, user.tokenVersion ?? 0]);
    return createHmac('sha256', this.key).update(says).digest('base64url');
  }

  /** Keeps one address from being flooded, whoever is asking and from wherever. */
  private mayMail(email: string): boolean {
    const now = Date.now();
    const recent = (this.sent.get(email) ?? []).filter((at) => now - at < HOUR_MS);
    if (recent.length >= MAX_PER_HOUR || recent.some((at) => now - at < MIN_GAP_MS)) return false;
    this.sent.delete(email);
    this.sent.set(email, [...recent, now]);
    // Oldest first: the ones most likely to be past their hour.
    for (const key of this.sent.keys()) {
      if (this.sent.size <= MAX_TRACKED) break;
      this.sent.delete(key);
    }
    return true;
  }
}

function expired(): BadRequestException {
  return new BadRequestException('This link has expired or was already used. Ask for a new one.');
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
