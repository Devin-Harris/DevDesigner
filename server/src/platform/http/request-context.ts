import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
  NestMiddleware,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type { Observable } from 'rxjs';
import type { RequestAnalytics } from '../analytics/analytics.types';
import { originClientIdOf, type CallerRequest } from './caller';

/** Per-request facts shared by logging, error reporting and analytics. */
export interface RequestContext {
  requestId: string;
  /** Account id once the auth guard has run (null for anonymous callers). */
  userId: string | null;
  /** Raw X-Guest-Id header; never logged as-is. */
  guestId: string | null;
  /** True when the caller presents an X-Share-Token (link-based access). */
  viaShareToken: boolean;
  /**
   * The trusted X-Client-Id (see originClientIdOf), set once the auth guard has
   * run; null when absent or not trusted. Realtime broadcasts skip this tab.
   */
  clientId: string | null;
  /** Analytics facts (actor, source, IP hash), set by the analytics middleware and interceptor. */
  analytics?: RequestAnalytics;
  /** SQL statements run for this request; counted only at LOG_LEVEL=debug (perf round 2, RP0.2). */
  queries?: number;
}

const storage = new AsyncLocalStorage<RequestContext>();
const REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;

export const REQUEST_ID_HEADER = 'X-Request-Id';

/** The current request's context, or undefined outside a request. */
export function requestContext(): RequestContext | undefined {
  return storage.getStore();
}

export function runWithRequestContext<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

const header = (req: IncomingMessage, name: string): string | null => {
  const value = req.headers[name];
  return typeof value === 'string' && value.length > 0 ? value : null;
};

/**
 * Request id from a well-formed incoming X-Request-Id, else a fresh UUID. Cached on
 * the request so pino-http's genReqId and the context middleware agree.
 */
export function resolveRequestId(req: IncomingMessage): string {
  const cached = (req as IncomingMessage & { id?: unknown }).id;
  if (typeof cached === 'string') return cached;
  const incoming = header(req, 'x-request-id');
  const id = incoming && REQUEST_ID.test(incoming) ? incoming : randomUUID();
  (req as IncomingMessage & { id?: string }).id = id;
  return id;
}

/** Opens the request's context and echoes X-Request-Id. Registered for all routes. */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  private readonly queryLog = new Logger('Queries');

  use(req: Request, res: Response, next: NextFunction): void {
    const requestId = resolveRequestId(req);
    res.setHeader(REQUEST_ID_HEADER, requestId);
    const ctx: RequestContext = {
      requestId,
      userId: null,
      guestId: header(req, 'x-guest-id'),
      viaShareToken: header(req, 'x-share-token') !== null,
      clientId: null,
    };
    res.on('finish', () => {
      if (ctx.queries) {
        this.queryLog.debug({ requestId, method: req.method, path: req.path, queries: ctx.queries }, 'SQL statements');
      }
    });
    runWithRequestContext(ctx, next);
  }
}

/** Count one SQL statement against the current request (no-op outside one). */
export function countQuery(): void {
  const ctx = storage.getStore();
  if (ctx) ctx.queries = (ctx.queries ?? 0) + 1;
}

/** Copies the caller resolved by the global auth guard into the context. */
@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const ctx = storage.getStore();
    if (ctx && context.getType() === 'http') {
      const req = context.switchToHttp().getRequest<CallerRequest>();
      ctx.userId = req.user?.id ?? null;
      ctx.clientId = originClientIdOf(req);
    }
    return next.handle();
  }
}

/** The trusted realtime client id of the current request (null outside one). */
export function originClientId(): string | null {
  return storage.getStore()?.clientId ?? null;
}
