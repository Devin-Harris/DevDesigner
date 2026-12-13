import type { NextFunction, Request, Response } from 'express';
import { presentedGuestId } from '../../identity/auth/guest-id';

/**
 * Who sent a large body, as far as can be told before parsing it. `null` means a
 * bearer token was presented and is not valid.
 */
export interface LargeBodyIdentity {
  userId: string | null;
  /** A project-scoped API token's project, else null. */
  tokenProjectId: string | null;
  /** A read-only API token. */
  readOnly: boolean;
}

export interface LargeBodyGateDeps {
  identify(req: Request): Promise<LargeBodyIdentity | null>;
  /** Whether this owner id or share link may write the project (false when missing or no access). */
  canWrite(projectId: string, ownerId: string | null, shareToken: string | null): Promise<boolean>;
}

export interface LargeBodyGateOptions {
  /** Declared bytes allowed in flight across all callers. */
  budgetBytes: number;
  /** Large bodies one caller may send at once. */
  perCaller: number;
  /** A large body must arrive in full within this long. */
  timeoutMs: number;
}

export const LARGE_BODY_GATE_DEFAULTS: LargeBodyGateOptions = {
  budgetBytes: 320 * 1024 * 1024,
  perCaller: 2,
  timeoutMs: 60_000,
};

/** Bytes in flight, overall and per caller (a weighted semaphore that never waits). */
export class ByteBudget {
  private used = 0;
  private readonly perCaller = new Map<string, number>();

  constructor(
    private readonly budget: number,
    private readonly perCallerMax: number,
  ) {}

  /** Reserve `bytes` for `caller`; returns the release function, or null when full. */
  tryTake(caller: string, bytes: number): (() => void) | null {
    const mine = this.perCaller.get(caller) ?? 0;
    if (mine >= this.perCallerMax || this.used + bytes > this.budget) return null;
    this.used += bytes;
    this.perCaller.set(caller, mine + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.used -= bytes;
      const left = (this.perCaller.get(caller) ?? 1) - 1;
      if (left <= 0) this.perCaller.delete(caller);
      else this.perCaller.set(caller, left);
    };
  }

  get inFlight(): number {
    return this.used;
  }
}

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);
/** Set once a request is admitted: prefix mounts (`/images`, `/images/raw`) can both match. */
const ADMITTED = Symbol('largeBodyAdmitted');
/** `/api/projects/<id>/...` (the routes mounted with this gate that act on one project). */
const PROJECT_PATH = /^\/api\/projects\/([^/?#]+)\//;

function refuse(res: Response, status: number, message: string, retryAfterS?: number): void {
  if (retryAfterS) res.setHeader('Retry-After', String(retryAfterS));
  res.status(status).json({ statusCode: status, message });
}

/**
 * Runs ahead of the large body parsers (security round 2, DS-2). Those parsers buffer
 * up to 200 MB before any guard, so without this an anonymous caller could exhaust
 * memory with a handful of parallel uploads, or hold it with slow ones. A large body
 * is accepted only when:
 * - it declares its Content-Length (no chunked uploads);
 * - the caller is identified: a session, a valid API token, a guest cookie the browser
 *   already had (not one minted by this very request), or a share link;
 * - for a project route, the caller can write that project (the route's own guard
 *   still decides the exact level afterwards);
 * - the declared size fits the shared byte budget and the caller has fewer than
 *   `perCaller` large bodies in flight (503 + Retry-After otherwise);
 * and it must arrive in full within `timeoutMs`.
 */
export function largeBodyGate(
  deps: LargeBodyGateDeps,
  options: LargeBodyGateOptions = LARGE_BODY_GATE_DEFAULTS,
  budget = new ByteBudget(options.budgetBytes, options.perCaller),
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const marked = req as Request & { [ADMITTED]?: true };
    if (!BODY_METHODS.has(req.method) || marked[ADMITTED]) return next();
    marked[ADMITTED] = true;
    void (async () => {
      const length = Number(req.headers['content-length']);
      if (!Number.isFinite(length) || length < 0 || req.headers['transfer-encoding']) {
        return refuse(res, 411, 'Large uploads must declare their Content-Length.');
      }
      const identity = await deps.identify(req);
      if (!identity) return refuse(res, 401, 'Invalid, expired or revoked API token.');
      if (identity.readOnly) return refuse(res, 403, 'This API token is read-only.');
      const guest = identity.userId ? null : presentedGuestId(req.headers.cookie);
      const ownerId = identity.userId ?? (guest ? `guest:${guest}` : null);
      const shareToken = typeof req.headers['x-share-token'] === 'string' ? req.headers['x-share-token'] : null;
      if (!ownerId && !shareToken) return refuse(res, 401, 'Sign in to upload this.');

      const projectId = PROJECT_PATH.exec(req.originalUrl)?.[1];
      if (projectId) {
        if (identity.tokenProjectId && identity.tokenProjectId !== projectId) return refuse(res, 404, 'Not found.');
        if (!(await deps.canWrite(decodeURIComponent(projectId), ownerId, shareToken))) {
          return refuse(res, 404, 'Not found.');
        }
      }

      const release = budget.tryTake(ownerId ?? `link:${shareToken}`, length);
      if (!release) return refuse(res, 503, 'The server is busy with other uploads. Try again shortly.', 5);
      const timer = setTimeout(() => {
        if (!req.complete) {
          refuse(res, 408, 'The upload took too long.');
          req.destroy();
        }
      }, options.timeoutMs);
      timer.unref?.();
      const done = (): void => {
        clearTimeout(timer);
        release();
      };
      res.once('finish', done);
      res.once('close', done);
      next();
    })().catch(next);
  };
}
