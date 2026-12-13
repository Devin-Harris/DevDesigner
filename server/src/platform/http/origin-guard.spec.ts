import type { Request, Response } from 'express';
import { originGuard } from './origin-guard';

describe('originGuard (security round 2, AU-9)', () => {
  const guard = originGuard(['https://app.example.com']);
  const run = (method: string, headers: Record<string, string>): number => {
    let status = 0;
    const res = {
      status(code: number) {
        status = code;
        return this;
      },
      json() {
        return this;
      },
    } as unknown as Response;
    guard({ method, headers: { host: 'api.example.com', ...headers } } as unknown as Request, res, () => {
      status = 200;
    });
    return status;
  };

  it('lets the client and same-origin pages write', () => {
    expect(run('POST', { origin: 'https://app.example.com' })).toBe(200);
    expect(run('DELETE', { origin: 'https://api.example.com' })).toBe(200);
  });

  it('refuses writes from another site', () => {
    expect(run('POST', { origin: 'https://evil.example' })).toBe(403);
    expect(run('POST', { origin: 'null' })).toBe(403);
    expect(run('PATCH', { 'sec-fetch-site': 'cross-site' })).toBe(403);
  });

  it('leaves reads and non-browser clients alone', () => {
    expect(run('GET', { origin: 'https://evil.example' })).toBe(200);
    expect(run('POST', {})).toBe(200);
    expect(run('POST', { 'sec-fetch-site': 'same-site' })).toBe(200);
  });
});
