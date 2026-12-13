import { configureDesktopHosts, isDesktopHostAllowed } from './desktop-host';
import { allowRealtimeRequest } from '../realtime/realtime-limits';
import type { IncomingMessage } from 'node:http';

describe('desktop Host allowlist (security round 2, AU-2)', () => {
  beforeAll(() => configureDesktopHosts(47823));

  it('accepts only the names the app uses, on its port', () => {
    expect(isDesktopHostAllowed('127.0.0.1:47823')).toBe(true);
    expect(isDesktopHostAllowed('LOCALHOST:47823')).toBe(true);
    expect(isDesktopHostAllowed('[::1]:47823')).toBe(true);
    expect(isDesktopHostAllowed('evil.example:47823')).toBe(false);
    expect(isDesktopHostAllowed('127.0.0.1:1234')).toBe(false);
    expect(isDesktopHostAllowed(undefined)).toBe(false);
  });

  it('refuses a rebound socket handshake even though Origin matches Host', () => {
    const handshake = (host: string, origin: string): boolean => {
      let ok = false;
      allowRealtimeRequest({ headers: { host, origin } } as unknown as IncomingMessage, (_e, success) => {
        ok = success;
      });
      return ok;
    };
    expect(handshake('evil.example:47823', 'http://evil.example:47823')).toBe(false);
    expect(handshake('127.0.0.1:47823', 'http://127.0.0.1:47823')).toBe(true);
  });
});
