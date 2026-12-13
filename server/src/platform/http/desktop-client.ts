import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import express, { type RequestHandler } from 'express';

/** Angular's output names: `main-TW6K7UOF.js`, `chunk-B5-pZ3RI.js`, `styles-KZMLH427.css`. */
export const HASHED_BUNDLE = /^[a-z]+-[A-Za-z0-9_-]{8}\.(?:js|css)$/;

/**
 * CLIENT_DIR set (desktop app, self-hosted image): the server also hosts the built
 * Angular client, so the page loads from the same origin as the API (no CORS, httpOnly
 * cookies just work, and Angular's path routing gets an index.html fallback).
 * Registered before helmet, which keeps its deny-all CSP for /api only.
 */
export function desktopClientMiddleware(clientDir: string): RequestHandler {
  const index = join(clientDir, 'index.html');
  if (!existsSync(index)) {
    throw new Error(`CLIENT_DIR has no index.html: ${clientDir}`);
  }
  const files = express.static(clientDir, {
    index: false,
    fallthrough: true,
    maxAge: 0,
    // Content-hashed bundles never change under their name: cache them for a year
    // (perf round 2, PS-10). Everything else (index.html, assets/) revalidates.
    setHeaders: (res, path) => {
      if (HASHED_BUNDLE.test(basename(path))) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    },
  });
  return (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === '/api' || req.path.startsWith('/socket.io')) {
      next();
      return;
    }
    // Page CSP: the Angular build adds a hash-based script-src meta tag; this header
    // only adds what a meta tag can't (framing) plus plugin/base restrictions.
    res.setHeader(
      'Content-Security-Policy',
      "object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    files(req, res, () => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      // dotfiles: 'allow' — sendFile checks the whole absolute path, and the Linux AppImage
      // runs from a hidden mount (/tmp/.mount_*), which would otherwise 404 every page.
      res.sendFile(index, { dotfiles: 'allow' });
    });
  };
}
