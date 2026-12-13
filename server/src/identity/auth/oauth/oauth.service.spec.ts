import { createHash } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { OAuthService } from './oauth.service';
import type { AuthService } from '../auth.service';

function setup(env: Record<string, string> = {}) {
  const config = new ConfigService({
    PUBLIC_API_URL: 'https://api.example.com/api',
    PUBLIC_APP_URL: 'https://app.example.com',
    GITHUB_CLIENT_ID: 'gh-id',
    GITHUB_CLIENT_SECRET: 'gh-secret',
    ...env,
  });
  const oauthSession = jest.fn().mockResolvedValue({ user: { id: 'user-1' } });
  const service = new OAuthService(config, { oauthSession } as unknown as AuthService);
  return { service, oauthSession };
}

const NONCE = 'browser-nonce-0123456789abcdef';
const NONCE_HASH = createHash('sha256').update(NONCE).digest('hex');

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('OAuthService', () => {
  it('lists only providers with credentials', () => {
    expect(setup().service.providers()).toEqual([{ id: 'github', name: 'GitHub' }]);
  });

  it('builds an authorize URL with state, PKCE and the callback', () => {
    const { service } = setup();
    const { url, cookie } = service.start('github', NONCE_HASH);
    const params = new URL(url).searchParams;
    const [state, verifier, nonceHash] = cookie.split('.');
    expect(nonceHash).toBe(NONCE_HASH);
    expect(params.get('state')).toBe(state);
    expect(verifier.length).toBeGreaterThan(20);
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('redirect_uri')).toBe('https://api.example.com/api/auth/oauth/github/callback');
  });

  it('refuses unconfigured and unknown providers', () => {
    const { service } = setup();
    expect(() => service.start('google', NONCE_HASH)).toThrow('not configured');
    expect(() => service.start('nope', NONCE_HASH)).toThrow();
  });

  it('rejects a callback whose state does not match the cookie', async () => {
    const { service, oauthSession } = setup();
    const target = await service.callback('github', { code: 'c', state: 'other' }, 'mine.verifier');
    expect(target).toBe('https://app.example.com/?oauth_error=state');
    expect(oauthSession).not.toHaveBeenCalled();
  });

  it('signs in with the verified primary email and issues a one-time code', async () => {
    const { service, oauthSession } = setup();
    service.fetchFn = jest.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('access_token')) return jsonResponse({ access_token: 'tok' });
      if (url.endsWith('/user/emails')) {
        return jsonResponse([
          { email: 'other@x.dev', primary: false, verified: true },
          { email: 'me@x.dev', primary: true, verified: true },
        ]);
      }
      return jsonResponse({ id: 42, login: 'octo', name: null });
    }) as typeof fetch;
    const { cookie } = service.start('github', NONCE_HASH);
    const target = await service.callback(
      'github',
      { code: 'c', state: cookie.split('.')[0] },
      cookie,
    );
    expect(oauthSession).toHaveBeenCalledWith('github', {
      id: '42',
      email: 'me@x.dev',
      emailVerified: true,
      name: 'octo',
    });
    const code = new URL(target).searchParams.get('oauth_code')!;
    expect(service.redeem(code, NONCE)).toBe('user-1');
    expect(service.redeem(code, NONCE)).toBeNull(); // one use only
  });

  it('reports a failed token exchange back to the client', async () => {
    const { service } = setup();
    service.fetchFn = jest.fn(async () => jsonResponse({ error: 'bad_verification_code' }, 400)) as typeof fetch;
    const { cookie } = service.start('github', NONCE_HASH);
    const target = await service.callback('github', { code: 'c', state: cookie.split('.')[0] }, cookie);
    expect(target).toBe('https://app.example.com/?oauth_error=failed');
  });

  describe('login CSRF and account linking (security round 2, AZ-6 / AZ-1)', () => {
    const githubOk = (): typeof fetch =>
      jest.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('access_token')) return jsonResponse({ access_token: 'tok' });
        if (url.endsWith('/user/emails')) return jsonResponse([{ email: 'me@x.dev', primary: true, verified: true }]);
        return jsonResponse({ id: 42, login: 'octo', name: null });
      }) as typeof fetch;

    it('refuses to start without a nonce hash', () => {
      expect(() => setup().service.start('github', '')).toThrow();
      expect(() => setup().service.start('github', 'not-hex')).toThrow();
    });

    it('a code only redeems with the nonce of the browser that started the flow', async () => {
      const { service } = setup();
      service.fetchFn = githubOk();
      const { cookie } = service.start('github', NONCE_HASH);
      const target = await service.callback('github', { code: 'c', state: cookie.split('.')[0] }, cookie);
      const code = new URL(target).searchParams.get('oauth_code')!;
      // Planted in another browser (no or a different nonce): refused, and used up.
      expect(service.redeem(code, 'some-other-browser-nonce')).toBeNull();
      expect(service.redeem(code, NONCE)).toBeNull();
    });

    it('rejects a state cookie from before nonces existed', async () => {
      const { service, oauthSession } = setup();
      const target = await service.callback('github', { code: 'c', state: 's' }, 's.verifier');
      expect(target).toBe('https://app.example.com/?oauth_error=state');
      expect(oauthSession).not.toHaveBeenCalled();
    });

    it('sends a password account to the link step instead of signing in', async () => {
      const { service, oauthSession } = setup();
      oauthSession.mockResolvedValue({ linkUserId: 'pw-user', provider: 'github', providerId: '42' });
      service.fetchFn = githubOk();
      const { cookie } = service.start('github', NONCE_HASH);
      const target = new URL(await service.callback('github', { code: 'c', state: cookie.split('.')[0] }, cookie));
      expect(target.searchParams.get('oauth_code')).toBeNull();
      expect(target.searchParams.get('oauth_provider')).toBe('github');
      const code = target.searchParams.get('oauth_link')!;
      // Not a sign-in code.
      expect(service.redeem(code, NONCE)).toBeNull();
      expect(service.linkCode(code, 'wrong-nonce-wrong-nonce')).toBeNull();
      expect(service.linkCode(code, NONCE)).toMatchObject({ userId: 'pw-user', provider: 'github', providerId: '42' });
      // Still there for a retry until consumed.
      expect(service.linkCode(code, NONCE)).not.toBeNull();
      service.consume(code);
      expect(service.linkCode(code, NONCE)).toBeNull();
    });
  });
});
