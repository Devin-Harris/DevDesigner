import type { NextFunction, Request, Response } from 'express';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defense in depth (security round 2, AU-9). A state-changing request that a
 * browser sends from a page on another site is refused before it reaches a route:
 *  - `Origin` present: it must be a configured client origin, or this server itself
 *    (desktop / self-hosted images serve the client from the API's own origin);
 *  - no `Origin` but `Sec-Fetch-Site: cross-site`: refused.
 * Requests with neither (MCP, desktop sync, curl: not browsers) pass; they carry an
 * API token or no credentials at all. The session cookie's SameSite setting stays
 * the first line of defense; this covers the gaps (form posts, beacons).
 */
export function originGuard(allowedOrigins: readonly string[]) {
  const allowed = new Set(allowedOrigins.map((o) => o.trim().replace(/\/$/, '')).filter(Boolean));
  return (req: Request, res: Response, next: NextFunction): void => {
    if (SAFE_METHODS.has(req.method)) return next();
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (origin !== undefined) {
      if (origin !== 'null' && (allowed.has(origin) || sameHost(origin, req.headers.host))) return next();
      return refuse(res);
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') return refuse(res);
    next();
  };
}

function sameHost(origin: string, host: string | undefined): boolean {
  try {
    return !!host && new URL(origin).host === host;
  } catch {
    return false;
  }
}

function refuse(res: Response): void {
  res.status(403).json({ statusCode: 403, message: 'Cross-site request refused.' });
}
