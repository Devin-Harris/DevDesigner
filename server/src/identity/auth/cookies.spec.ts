import type { Request, Response } from 'express';
import { baseCookieOptions, durationMs, readCookie } from './cookies';
import { guestCookieMiddleware, GUEST_COOKIE, GuestMintLimiter, presentedGuestId } from './guest-id';

const config = (values: Record<string, string>) => ({
  get: <T>(key: string, fallback: T): T => (values[key] as T) ?? fallback,
});

describe('cookies', () => {
  it('reads one cookie out of a header', () => {
    expect(readCookie('a=1; access_token=x%20y; b=2', 'access_token')).toBe('x y');
    expect(readCookie('a=1', 'access_token')).toBeNull();
    expect(readCookie(undefined, 'a')).toBeNull();
    expect(readCookie('a=%E0%A4%A', 'a')).toBeNull();
  });

  it('parses JWT-style durations', () => {
    expect(durationMs('7d', 1)).toBe(7 * 86_400_000);
    expect(durationMs('12h', 1)).toBe(12 * 3_600_000);
    expect(durationMs('3600', 1)).toBe(3600); // bare strings are ms, like jsonwebtoken
    expect(durationMs('soon', 42)).toBe(42);
    expect(durationMs(undefined, 42)).toBe(42);
  });

  it('forces Secure and Partitioned for SameSite=None', () => {
    expect(baseCookieOptions(config({ COOKIE_SAMESITE: 'none' }), 1000)).toMatchObject({
      sameSite: 'none',
      secure: true,
      partitioned: true,
      httpOnly: true,
      maxAge: 1000,
    });
    expect(baseCookieOptions(config({}), 1000)).toMatchObject({ sameSite: 'lax', secure: false, partitioned: false });
  });
});

describe('guest cookie (security round 2, AZ-8)', () => {
  const id = 'abcdefghijklmnop1234';
  const other = 'zzzzzzzzzzzzzzzz9999';

  function run(
    method: string,
    headers: Record<string, string>,
    limiter = new GuestMintLimiter(),
  ): { req: { headers: Record<string, unknown> }; res: { cookie: jest.Mock } } {
    const req = { method, ip: '203.0.113.5', headers: { ...headers } as Record<string, unknown> };
    const res = { cookie: jest.fn() };
    const next = jest.fn();
    guestCookieMiddleware(config({}), limiter)(req as unknown as Request, res as unknown as Response, next);
    expect(next).toHaveBeenCalled();
    return { req, res };
  }

  it('never trusts a header-only guest id', () => {
    const { req, res } = run('GET', { 'x-guest-id': id });
    expect(res.cookie).not.toHaveBeenCalled();
    expect(req.headers['x-guest-id']).toBeUndefined();
  });

  it('mints a fresh cookie on the first write, ignoring the header', () => {
    const { req, res } = run('POST', { 'x-guest-id': id });
    const minted = res.cookie.mock.calls[0][1] as string;
    expect(res.cookie).toHaveBeenCalledWith(GUEST_COOKIE, expect.any(String), expect.objectContaining({ httpOnly: true }));
    expect(minted).not.toBe(id);
    expect(req.headers['x-guest-id']).toBe(minted);
  });

  it('lets the cookie win over a different header', () => {
    const { req, res } = run('POST', { cookie: `${GUEST_COOKIE}=${id}`, 'x-guest-id': other });
    expect(res.cookie).not.toHaveBeenCalled();
    expect(req.headers['x-guest-id']).toBe(id);
  });

  it('caps new guest identities per address', () => {
    const limiter = new GuestMintLimiter(2);
    expect(run('POST', {}, limiter).res.cookie).toHaveBeenCalled();
    expect(run('POST', {}, limiter).res.cookie).toHaveBeenCalled();
    const third = run('POST', {}, limiter);
    expect(third.res.cookie).not.toHaveBeenCalled();
    expect(third.req.headers['x-guest-id']).toBeUndefined();
  });

  it('resolves socket handshakes from the cookie only', () => {
    expect(presentedGuestId(`${GUEST_COOKIE}=${id}`)).toBe(id);
    expect(presentedGuestId(undefined)).toBeNull();
  });
});
