import { request as httpRequest } from 'node:http';
import type { Request, Response } from 'express';

/** Public path the database GUI is served under (must match sqlite-web's --url-prefix). */
export const DB_ADMIN_PATH = '/_db';

/** Requests per minute one client IP may make to the database GUI. */
export const DB_ADMIN_REQUESTS_PER_MIN = 120;

/** Cookies sqlite-web itself sets (Flask's session); every other cookie stays here. */
const UPSTREAM_COOKIES = new Set(['session']);
/** App credentials that must never reach the sidecar. */
const DROPPED_HEADERS = ['authorization', 'x-share-token', 'x-guest-id', 'x-client-id'];

/** The request headers sent upstream: the app's credentials removed. */
export function forwardedHeaders(req: Pick<Request, 'headers'>, port: number): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || DROPPED_HEADERS.includes(name) || name === 'cookie') continue;
    headers[name] = value;
  }
  const cookies = (req.headers.cookie ?? '')
    .split(';')
    .map((c) => c.trim())
    .filter((c) => UPSTREAM_COOKIES.has(c.slice(0, c.indexOf('=')).trim()));
  if (cookies.length) headers['cookie'] = cookies.join('; ');
  headers['host'] = req.headers.host ?? `127.0.0.1:${port}`;
  return headers;
}

/**
 * Reverse proxy for the optional sqlite-web sidecar (server/scripts/start.sh).
 * The sidecar only listens on loopback, and Railway gives a service one public
 * port, so the app forwards `/_db/*` to it. sqlite-web enforces its own password
 * (SQLITE_WEB_PASSWORD); this is only mounted when DB_ADMIN_PASSWORD is set.
 *
 * Mounted before helmet and the body parsers so the request streams through
 * untouched and the GUI keeps its own headers (our API CSP would block its UI).
 *
 * Hardening (security round 2, AZ-7 / AU-11): the sidecar runs read-only unless
 * DB_ADMIN_READ_ONLY=false (start.sh), the password must be long (env.validation),
 * requests are rate-limited per client IP (its login has no lockout), and the app's
 * own credentials (session / guest cookies, bearer and share headers) are never
 * forwarded: only sqlite-web's own `session` cookie is.
 */
export function dbAdminProxy(port: number, limit = DB_ADMIN_REQUESTS_PER_MIN) {
  const hits = new Map<string, { count: number; windowStart: number }>();
  return (req: Request, res: Response): void => {
    const now = Date.now();
    const key = req.ip ?? req.socket.remoteAddress ?? '?';
    const hit = hits.get(key);
    if (!hit || now - hit.windowStart >= 60_000) {
      if (hits.size > 10_000) hits.clear();
      hits.set(key, { count: 1, windowStart: now });
    } else if (++hit.count > limit) {
      res.status(429).type('text/plain').send('Too many requests.');
      return;
    }
    // Express strips the mount path; sqlite-web expects it (it runs with --url-prefix).
    const path = DB_ADMIN_PATH + (req.url === '/' ? '/' : req.url);
    const upstream = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: req.method,
        path,
        headers: forwardedHeaders(req, port),
      },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on('error', (err) => {
      if (res.headersSent) {
        res.destroy(err);
        return;
      }
      res.status(502).type('text/plain').send('Database admin is not running.');
    });
    req.pipe(upstream);
  };
}
