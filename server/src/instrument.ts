import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import type * as SentryNs from '@sentry/nestjs';
import { scrubQueryString, scrubUrl } from '@devdesigner/shared';

/**
 * Sentry bootstrap; imported first in main.ts so its instrumentation patches
 * modules before they load. Runs before ConfigModule, so SENTRY_* are also read
 * from a local .env here. A no-op unless SENTRY_DSN is set: the SDK is only
 * required then (loading it costs ~400 ms of startup and RAM for nothing otherwise).
 */
function sentryEnv(key: string): string | undefined {
  if (process.env[key]) return process.env[key];
  try {
    return parseEnv(readFileSync(resolve(process.cwd(), '.env'), 'utf8'))[key];
  } catch {
    return undefined;
  }
}

const SCRUBBED_HEADERS = ['authorization', 'cookie', 'set-cookie', 'x-share-token', 'x-guest-id'];

// Desktop installs never report errors anywhere (telemetry is off in desktop mode).
const desktop = ['true', '1', 'yes'].includes((sentryEnv('DESKTOP') ?? '').toLowerCase());
const dsn = desktop ? undefined : sentryEnv('SENTRY_DSN');

/** True when the Sentry SDK is loaded and initialised (app.module wires SentryModule only then). */
export const sentryEnabled = Boolean(dsn);

/** The loaded SDK, or undefined when Sentry is off. */
export const sentry: typeof SentryNs | undefined = dsn
  ? // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('@sentry/nestjs') as typeof SentryNs)
  : undefined;

if (sentry) {
  const Sentry = sentry;
  const rate = Number(sentryEnv('SENTRY_TRACES_SAMPLE_RATE') ?? 0);
  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV ?? 'development',
    // v11's replacement for sendDefaultPii: false (no user info, cookies, bodies or credential headers).
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpBodies: [],
      httpHeaders: { request: { deny: SCRUBBED_HEADERS }, response: { deny: ['set-cookie'] } },
    },
    tracesSampleRate: Number.isFinite(rate) && rate >= 0 && rate <= 1 ? rate : 0,
    beforeSendTransaction(event) {
      if (event.request?.url) event.request.url = scrubUrl(event.request.url);
      if (event.transaction) event.transaction = scrubUrl(event.transaction);
      return event;
    },
    beforeBreadcrumb(crumb) {
      if (typeof crumb.data?.url === 'string') crumb.data.url = scrubUrl(crumb.data.url);
      if (crumb.message) crumb.message = scrubUrl(crumb.message);
      return crumb;
    },
    beforeSend(event) {
      const request = event.request;
      if (request) {
        delete request.cookies;
        delete request.data;
        // Share tokens and one-time codes in the URL (security round 2, AU-14).
        if (request.url) request.url = scrubUrl(request.url);
        if (typeof request.query_string === 'string') request.query_string = scrubQueryString(request.query_string);
        else delete request.query_string;
        if (request.headers) {
          for (const name of Object.keys(request.headers)) {
            if (SCRUBBED_HEADERS.includes(name.toLowerCase())) delete request.headers[name];
          }
        }
      }
      return event;
    },
  });
}
