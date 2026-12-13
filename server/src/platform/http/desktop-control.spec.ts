import { NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { assertDesktopControl, DESKTOP_CONTROL_HEADER } from './desktop-control';

describe('assertDesktopControl (security round 2, AU-2)', () => {
  const token = 'x'.repeat(43);
  const config = (env: Record<string, string>) =>
    ({ get: (k: string, d?: string) => env[k] ?? d }) as unknown as ConfigService;
  const req = (headers: Record<string, string>, ip = '127.0.0.1') =>
    ({ header: (n: string) => headers[n.toLowerCase()], socket: { remoteAddress: ip } }) as unknown as Request;
  const desktop = config({ DESKTOP: 'true', DESKTOP_CONTROL_TOKEN: token });

  it('accepts the main process (loopback + control token)', () => {
    expect(() => assertDesktopControl(desktop, req({ [DESKTOP_CONTROL_HEADER]: token }))).not.toThrow();
  });

  it('refuses a loopback caller without the token (a page, another local process)', () => {
    expect(() => assertDesktopControl(desktop, req({}))).toThrow(NotFoundException);
    expect(() => assertDesktopControl(desktop, req({ [DESKTOP_CONTROL_HEADER]: 'y'.repeat(43) }))).toThrow(
      NotFoundException,
    );
  });

  it('refuses non-loopback callers and non-desktop servers', () => {
    expect(() => assertDesktopControl(desktop, req({ [DESKTOP_CONTROL_HEADER]: token }, '10.0.0.2'))).toThrow();
    expect(() =>
      assertDesktopControl(config({ DESKTOP_CONTROL_TOKEN: token }), req({ [DESKTOP_CONTROL_HEADER]: token })),
    ).toThrow();
  });
});
