import { randomBytes } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { baseCookieOptions, readCookie, type CookieConfig } from './cookies';
import { ipBucket } from '../../platform/http/ip-bucket';

/**
 * Anonymous callers identify their browser with a random guest id. Projects
 * created without an account are owned by `guest:<id>`, so one browser's guest
 * projects are invisible to every other browser.
 *
 * The id lives ONLY in an httpOnly cookie the server mints (security L-2, round 2
 * AZ-8): page script never sees it, and an `X-Guest-Id` header is ignored. Ids
 * older clients kept in localStorage are moved into the cookie once through
 * `POST /projects/adopt-guest`, which only accepts an id that owns projects.
 */
const GUEST_ID = /^[A-Za-z0-9_-]{16,64}$/;

/** Name of the httpOnly guest cookie. */
export const GUEST_COOKIE = 'dd_guest';
/** Guest cookies live a year (refreshed whenever one is set). */
export const GUEST_COOKIE_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;
/** New guest identities one client address may get per hour (round 2, DS-3 rotation). */
export const GUEST_MINTS_PER_HOUR = 30;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isGuestId(raw: unknown): raw is string {
  return typeof raw === 'string' && GUEST_ID.test(raw);
}

export function guestOwnerId(raw: unknown): string | null {
  return isGuestId(raw) ? `guest:${raw}` : null;
}

/** The guest id a request (or socket handshake) presents: the cookie only. */
export function presentedGuestId(cookieHeader: string | undefined): string | null {
  const fromCookie = readCookie(cookieHeader, GUEST_COOKIE);
  return isGuestId(fromCookie) ? fromCookie : null;
}

export function mintGuestId(): string {
  return randomBytes(24).toString('base64url');
}

/** Per-address budget for minting guest identities (in memory, hourly window). */
export class GuestMintLimiter {
  private readonly windows = new Map<string, { count: number; start: number }>();

  constructor(
    private readonly perHour = GUEST_MINTS_PER_HOUR,
    private readonly now: () => number = Date.now,
  ) {}

  take(ip: string | undefined): boolean {
    const key = ipBucket(ip);
    const now = this.now();
    const w = this.windows.get(key);
    if (!w || now - w.start >= 3_600_000) {
      if (this.windows.size > 50_000) this.windows.clear();
      this.windows.set(key, { count: 1, start: now });
      return true;
    }
    if (w.count >= this.perHour) return false;
    w.count++;
    return true;
  }
}

/**
 * Express middleware (runs before guards): settles the request's guest id and
 * writes it into X-Guest-Id, the one place every reader (caller, rate limits,
 * analytics) takes it from. A client-sent X-Guest-Id is always discarded. A caller
 * without the cookie gets one minted on its first state-changing request (reads
 * need no identity, which also keeps a burst of parallel first-load GETs from
 * minting several), within a per-address hourly budget.
 */
export function guestCookieMiddleware(config: CookieConfig, limiter = new GuestMintLimiter()) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const fromCookie = readCookie(req.headers.cookie, GUEST_COOKIE);
    if (isGuestId(fromCookie)) {
      req.headers['x-guest-id'] = fromCookie;
      return next();
    }
    delete req.headers['x-guest-id'];
    if (!SAFE_METHODS.has(req.method) && limiter.take(req.ip ?? req.socket?.remoteAddress)) {
      const id = mintGuestId();
      res.cookie(GUEST_COOKIE, id, baseCookieOptions(config, GUEST_COOKIE_MAX_AGE_MS));
      req.headers['x-guest-id'] = id;
    }
    next();
  };
}
