import type { NextFunction, Request, Response } from 'express';

/**
 * DNS-rebinding defense for the desktop app's local server (security round 2, AU-2).
 *
 * The desktop server listens on loopback and treats a loopback caller as its
 * signed-in user. A web page can still reach it by pointing its own hostname at
 * 127.0.0.1 (DNS rebinding): the browser then sends `Host: evil.example:<port>` and
 * counts the page as same-origin. Only the names the app itself uses are accepted.
 */
let allowedHosts: ReadonlySet<string> | null = null;

/** Turn the check on for this port (desktop mode only). */
export function configureDesktopHosts(port: number): void {
  allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
}

/** True when no desktop host list is configured, or `host` is on it. */
export function isDesktopHostAllowed(host: string | undefined): boolean {
  if (!allowedHosts) return true;
  return !!host && allowedHosts.has(host.toLowerCase());
}

/** Express middleware: refuse any request whose Host is not the app's own. */
export function desktopHostMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (isDesktopHostAllowed(req.headers.host)) return next();
    res.status(421).type('text/plain').send('Misdirected request');
  };
}
