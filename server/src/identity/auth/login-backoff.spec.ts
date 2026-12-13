import { LoginBackoff } from './login-backoff';

describe('LoginBackoff', () => {
  let now = 1_000_000;
  const clock = (): number => now;

  beforeEach(() => {
    now = 1_000_000;
  });

  it('allows the first five failures, then locks with a doubling delay', () => {
    const b = new LoginBackoff(clock);
    for (let i = 0; i < 5; i++) b.recordFailure('a@x.test');
    expect(b.retryAfterMs('a@x.test')).toBe(0);
    b.recordFailure('a@x.test');
    expect(b.retryAfterMs('a@x.test')).toBe(30_000);
    now += 30_000;
    expect(b.retryAfterMs('a@x.test')).toBe(0);
    b.recordFailure('a@x.test');
    expect(b.retryAfterMs('a@x.test')).toBe(60_000);
  });

  it('caps the delay at 15 minutes', () => {
    const b = new LoginBackoff(clock);
    for (let i = 0; i < 30; i++) b.recordFailure('a@x.test');
    expect(b.retryAfterMs('a@x.test')).toBe(15 * 60_000);
  });

  it('is per email and cleared by a success', () => {
    const b = new LoginBackoff(clock);
    for (let i = 0; i < 6; i++) b.recordFailure('a@x.test');
    expect(b.retryAfterMs('b@x.test')).toBe(0);
    b.recordSuccess('a@x.test');
    expect(b.retryAfterMs('a@x.test')).toBe(0);
  });

  it('forgets failures after an hour', () => {
    const b = new LoginBackoff(clock);
    for (let i = 0; i < 6; i++) b.recordFailure('a@x.test');
    now += 61 * 60_000;
    expect(b.retryAfterMs('a@x.test')).toBe(0);
    b.recordFailure('a@x.test');
    expect(b.retryAfterMs('a@x.test')).toBe(0);
  });

  it('does not lock the owner out from a clean address (security round 2, AU-8)', () => {
    const b = new LoginBackoff(clock);
    for (let i = 0; i < 40; i++) b.recordFailure('a@x.test', `10.0.0.${i % 4}`);
    expect(b.retryAfterMs('a@x.test', '10.0.0.1')).toBeGreaterThan(0);
    expect(b.retryAfterMs('a@x.test', '192.168.1.9')).toBe(0);
  });

  it('locks a sprayer once the email-wide count is exceeded, even on its first lock-free address', () => {
    const b = new LoginBackoff(clock);
    // 31 addresses, one failure each: no address is over its own limit.
    for (let i = 0; i < 31; i++) b.recordFailure('a@x.test', `10.0.1.${i}`);
    expect(b.retryAfterMs('a@x.test', '10.0.1.3')).toBe(30_000);
    expect(b.retryAfterMs('a@x.test', '172.16.0.1')).toBe(0);
  });
});
