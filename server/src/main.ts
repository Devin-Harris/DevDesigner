import './instrument';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import 'reflect-metadata';
import compression from 'compression';
import helmet from 'helmet';
import { json, raw } from 'body-parser';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { guestCookieMiddleware } from './identity/auth/guest-id';
import { REQUEST_ID_HEADER } from './platform/http/request-context';
import { appPageRedirect } from './platform/http/app-page-redirect';
import { desktopClientMiddleware } from './platform/http/desktop-client';
import { configureDesktopHosts, desktopHostMiddleware } from './platform/http/desktop-host';
import { DB_ADMIN_PATH, dbAdminProxy } from './platform/http/db-admin-proxy';
import { MEDIA_MIME_TYPES, TELEMETRY_MAX_BODY_BYTES } from '@devdesigner/shared';
import { originGuard } from './platform/http/origin-guard';
import { largeBodyGate } from './platform/http/large-body-gate';
import { AuthService } from './identity/auth/auth.service';
import { ApiTokenService } from './identity/auth/api-token.service';
import { AccessService } from './collaboration/access/access.service';
import { configureEmbedOrigins } from './projects/canvas/elements/elements.service';
import { configureForwardedIp } from './platform/throttle/rate-limit';

/**
 * JSON body limits. Body parsing runs before guards, so the global cap stays small;
 * only routes that legitimately carry big payloads get more. Compressed request
 * bodies are refused (inflate: false) so the limit is the real in-memory size.
 */
const GLOBAL_BODY_LIMIT = '2mb';
const LARGE_BODY_ROUTES: Array<{ path: string; limit: string }> = [
  // Export files embed every image/video as base64 (round-trips the old 200 MB cap).
  { path: '/api/projects/import', limit: '200mb' },
  { path: '/api/projects/:projectId/import-content', limit: '200mb' },
  { path: '/api/projects/:projectId/mirror-content', limit: '200mb' },
  // 40 MB video is ~54 MB of base64 (UploadImageDto caps data at 56M chars).
  { path: '/api/projects/:projectId/images', limit: '60mb' },
  // Up to 2000 batch entries / 5000 clone rows, each element up to ~50k chars of text.
  { path: '/api/projects/:projectId/batch', limit: '20mb' },
  { path: '/api/projects/:projectId/clone', limit: '20mb' },
  // Theme libraries (up to 100 themes with master items).
  { path: '/api/projects/:projectId/themes', limit: '10mb' },
  { path: '/api/me/themes', limit: '10mb' },
];
const RAW_UPLOAD_PATH = '/api/projects/:projectId/images/raw';

/**
 * gzip for API JSON and the static client. Raster images are already compressed, so
 * they are skipped (SVG is text and is not). Mounted once, as early as the client.
 */
function compressResponses() {
  return compression({
    threshold: 1024,
    filter: (req, res) =>
      !/^image\/(?!svg)/.test(String(res.getHeader('Content-Type') ?? '')) && compression.filter(req, res),
  });
}

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  const config = app.get(ConfigService);
  // Railway terminates TLS one proxy hop in front of us: trust exactly that many
  // X-Forwarded-For entries so req.ip (the rate-limit key) is the real client.
  app.set('trust proxy', config.get<number>('TRUST_PROXY_HOPS', 1));
  app.disable('x-powered-by');
  const desktop = config.get<string>('DESKTOP') === 'true';
  const port = config.get<number>('PORT', 3000);
  if (desktop) {
    // First of all: a request for any other hostname is a DNS-rebinding attempt.
    configureDesktopHosts(Number(port));
    app.use(desktopHostMiddleware());
  }
  // Optional sqlite-web GUI (sidecar started by scripts/start.sh). Before helmet and
  // the body parsers so requests stream through with the GUI's own headers.
  if (process.env.DB_ADMIN_PASSWORD && !config.get<string>('DATABASE_URL')) {
    app.use(DB_ADMIN_PATH, dbAdminProxy(Number(process.env.DB_ADMIN_PORT ?? 8081)));
  }
  // Desktop app / self-hosted image: serve the client from this origin (before helmet's API-only CSP).
  // Compressed like the API (perf round 2, PS-10: the 1+ MB bundles went out raw).
  const clientDir = config.get<string>('CLIENT_DIR', '');
  if (clientDir) {
    app.use(compressResponses());
    app.use(desktopClientMiddleware(clientDir));
  } else {
    app.use(appPageRedirect(config.get<string>('PUBLIC_APP_URL', 'http://localhost:4242')));
  }
  // Security headers (security S4.1). The API only serves JSON and media, so its CSP
  // denies everything and forbids framing. Media is embedded by the client from
  // another site (Railway subdomains), so Cross-Origin-Resource-Policy stays open.
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }),
  );

  // Cross-site writes are refused before any parsing (security round 2, AU-9).
  const corsOrigin = config.get<string>('CORS_ORIGIN', 'http://localhost:4242');
  app.use('/api', originGuard(corsOrigin.split(',')));
  // Live frames never show the app itself (security round 2, CL-4).
  // The remote MCP server may name the caller it forwards for (security round 2, DS-7).
  configureForwardedIp(process.env.MCP_FORWARD_SECRET);
  configureEmbedOrigins([
    corsOrigin,
    config.get<string>('PUBLIC_APP_URL'),
    config.get<string>('PUBLIC_API_URL'),
  ]);

  // Guest identity comes from the server-issued httpOnly cookie (security L-2).
  app.use(guestCookieMiddleware(config));

  // Large bodies are admitted (identified caller, write access, shared byte budget,
  // 60 s deadline) before any of them is buffered (security round 2, DS-2).
  const auth = app.get(AuthService);
  const apiTokens = app.get(ApiTokenService);
  const access = app.get(AccessService);
  const gate = largeBodyGate({
    identify: async (req) => {
      const header = req.headers.authorization;
      if (typeof header === 'string' && /^Bearer\s+/i.test(header)) {
        const user = await apiTokens.verify(header.replace(/^Bearer\s+/i, '').trim());
        if (!user) return null;
        return { userId: user.id, tokenProjectId: user.viaToken?.projectId ?? null, readOnly: user.viaToken?.scope === 'read' };
      }
      return { userId: auth.verifySession(req.headers.cookie)?.id ?? null, tokenProjectId: null, readOnly: false };
    },
    canWrite: async (projectId, ownerId, shareToken) => {
      try {
        const level = await access.resolveProjectAccess(projectId, ownerId, shareToken);
        return level === 'OWNER' || level === 'EDIT';
      } catch {
        return false;
      }
    },
  });
  for (const path of [...LARGE_BODY_ROUTES.map((r) => r.path), RAW_UPLOAD_PATH]) {
    app.use(path, gate);
  }

  // Route-scoped parsers first: once one has parsed a body, the global one skips it.
  // Raw media upload: the body is the file itself (40 MB video max, checked again in the service).
  app.use(
    RAW_UPLOAD_PATH,
    // Media types only: anything else stays unparsed and the route refuses it, so a
    // plain cross-site form (text/plain, multipart) cannot reach it (round 2, AU-9).
    raw({
      type: (req) => MEDIA_MIME_TYPES.includes(String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()),
      limit: '41mb',
      inflate: false,
    }),
  );
  // Analytics beacon: tiny bodies only. sendBeacon posts text/plain to avoid a CORS preflight.
  app.use(
    '/api/telemetry',
    json({
      limit: TELEMETRY_MAX_BODY_BYTES,
      type: ['application/json', 'text/plain'],
      inflate: false,
    }),
  );
  for (const { path, limit } of LARGE_BODY_ROUTES) {
    app.use(path, json({ limit, inflate: false }));
  }
  // JSON only: no urlencoded parser, so a plain HTML form cannot post a body any
  // route accepts (login CSRF, security round 2 AZ-6 / AU-9).
  app.use(json({ limit: GLOBAL_BODY_LIMIT, inflate: false }));
  // Project graphs and export files are large, repetitive JSON; gzip cuts them 5-10x.
  if (!clientDir) app.use(compressResponses());

  // All routes are served under /api (see BUILD_INSTRUCTIONS.md section 5).
  app.setGlobalPrefix('api');

  // Global DTO validation. Controllers only parse/validate; logic lives in services.
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.enableCors({
    origin: corsOrigin.split(',').map((o) => o.trim()),
    // Share tokens travel in X-Share-Token for anonymous link-based access;
    // X-Client-Id tags each write so its realtime broadcast can skip the origin tab;
    // X-MCP-Tool names the MCP tool behind a request (analytics only).
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Share-Token',
      'X-Client-Id',
      'X-Guest-Id',
      'X-MCP-Tool',
      REQUEST_ID_HEADER,
    ],
    exposedHeaders: [REQUEST_ID_HEADER],
    credentials: true,
    // Browsers cap this (Chrome 2 h); without it every write preflights again (perf round 2, PN-1a).
    maxAge: 7200,
  });

  // Desktop: the server is private to this machine (the Electron shell talks to it over loopback).
  await (desktop ? app.listen(port, '127.0.0.1') : app.listen(port));

  app.get(Logger).log(`DevDesigner API listening on http://localhost:${port}/api`, 'Bootstrap');
  // Run by the desktop shell: it waits for this (desktop/src/server-host.ts).
  (process as { parentPort?: { postMessage(message: unknown): void } }).parentPort?.postMessage({ type: 'ready' });
}

void bootstrap();
