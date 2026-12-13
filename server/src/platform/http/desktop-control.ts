import { timingSafeEqual } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { isLoopback } from './loopback';

/** Header the Electron main process sends its per-launch DESKTOP_CONTROL_TOKEN in. */
export const DESKTOP_CONTROL_HEADER = 'x-desktop-control';

/**
 * 404 unless this is a DESKTOP server and the loopback caller sent the per-launch
 * DESKTOP_CONTROL_TOKEN only the Electron main process knows.
 */
export function assertDesktopControl(config: ConfigService, req: Request): void {
  const expected = config.get<string>('DESKTOP_CONTROL_TOKEN', '');
  const given = req.header(DESKTOP_CONTROL_HEADER) ?? '';
  const ok =
    config.get<string>('DESKTOP') === 'true' &&
    isLoopback(req.socket.remoteAddress) &&
    expected.length >= 32 &&
    given.length === expected.length &&
    timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  if (!ok) throw new NotFoundException();
}
