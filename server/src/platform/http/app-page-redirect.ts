import type { RequestHandler } from 'express';

const PROJECT_PAGE = /^\/projects\/[0-9a-f-]{36}\/?$/i;

/**
 * The desktop app only knows this server's API address, and opens a synced project's page
 * there ("Open on server", Share). Where the web app is hosted at another address, send the
 * browser on to it. The target is always PUBLIC_APP_URL, never anything from the request.
 */
export function appPageRedirect(appUrl: string): RequestHandler {
  // An address without a scheme can't be redirected to: page requests stay a 404, as before.
  const host = URL.canParse(appUrl) ? new URL(appUrl).host : '';
  const base = appUrl.replace(/\/+$/, '');
  return (req, res, next) => {
    // Same host: the web app isn't served here after all, and a redirect would loop.
    if (
      !host ||
      req.method !== 'GET' ||
      !PROJECT_PAGE.test(req.path) ||
      req.headers.host === host
    ) {
      next();
      return;
    }
    res.redirect(302, `${base}${req.path}${req.query.share === undefined ? '' : '?share=1'}`);
  };
}
