import type { IncomingMessage } from 'node:http';
import { isDesktopHostAllowed } from '../http/desktop-host';
import { ipBucket } from '../http/ip-bucket';

/**
 * Guards for the realtime gateway (security M-3, L-6; perf S13): origin check,
 * connection caps, payload shape/size checks and per-socket rate limits for the
 * presence relays. Pure helpers so they can be tested without a socket server.
 */

/** Largest socket.io message accepted (the biggest legit one is a ~20 KB selection). */
export const MAX_SOCKET_MESSAGE_BYTES = 64_000;
/** Frames above this are deflated (mutations with text/runs); cursor frames stay raw. */
export const DEFLATE_THRESHOLD_BYTES = 2048;
/** Open sockets allowed from one client IP (tabs, plus headroom for a shared NAT). */
export const MAX_SOCKETS_PER_IP = 50;
/** Open sockets allowed in one project room. */
export const MAX_SOCKETS_PER_PROJECT = 200;
/**
 * Room slots only the owner and editors may take: view-only sockets are refused once
 * the room is this close to full (security round 2, DS-8).
 */
export const RESERVED_EDITOR_SLOTS = 20;
/** View-only sockets per share link: a link posted publicly can't fill rooms alone (DS-8). */
export const MAX_SOCKETS_PER_SHARE_TOKEN = 50;
/** New realtime connections per client address: steady rate per second and burst (DS-8). */
export const HANDSHAKE_BUDGET = { rate: 1, burst: 60 } as const;
/** Addresses whose handshake budget is remembered (least recently used dropped first). */
const MAX_HANDSHAKE_BUCKETS = 10_000;
/** A room's roster goes out at most once per this many ms; joins/leaves in between coalesce. */
export const ROSTER_MIN_INTERVAL_MS = 250;
/** Cursor samples are sent to a room at most this often, all of them in one frame (PS-9). */
export const CURSOR_TICK_MS = 50;
/** How often every open socket's access is re-checked (expired links, sessions). */
export const REAUTHORIZE_INTERVAL_MS = 5 * 60_000;

/** Ids in a selection relay. */
export const MAX_SELECTION_IDS = 500;
export const MAX_RELAY_ID_LENGTH = 64;
/** Canvas coordinates beyond this are nonsense (and would only bloat frames). */
const MAX_COORD = 1e9;

/** Token-bucket budgets per relay event: steady rate per second and burst size. */
export const RELAY_BUDGETS = {
  // The client sends cursors at ~25/s and laser samples at ~30/s.
  cursor: { rate: 30, burst: 60 },
  laser: { rate: 30, burst: 60 },
  selection: { rate: 5, burst: 10 },
  present: { rate: 2, burst: 5 },
} as const;
export type RelayKind = keyof typeof RELAY_BUDGETS;

// --- origin ------------------------------------------------------------------

const DEFAULT_ORIGIN = 'http://localhost:4242';
let origins = parseOrigins(DEFAULT_ORIGIN);

function parseOrigins(raw: string): string[] {
  return raw
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
}

/**
 * Set the client origins from the validated CORS_ORIGIN (the gateway does this
 * from ConfigService at construction, before any handshake is accepted).
 */
export function configureAllowedOrigins(raw: string | undefined): void {
  origins = parseOrigins(raw && raw.trim() ? raw : DEFAULT_ORIGIN);
}

/** The configured client origins. */
export function allowedOrigins(): string[] {
  return origins;
}

/**
 * Whether a handshake may proceed. Browsers always send Origin on a websocket
 * upgrade, so a missing one is a non-browser client: those are refused unless they
 * authenticate with an API token (see {@link allowRealtimeRequest}). Same-origin
 * deployments (client served by the API host) are allowed even if CORS_ORIGIN
 * does not list that host.
 */
export function isAllowedOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return false;
  if (allowedOrigins().includes(origin)) return true;
  try {
    return !!host && new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** engine.io `allowRequest`: refuse the handshake from a foreign origin. */
export function allowRealtimeRequest(
  req: IncomingMessage,
  callback: (err: string | null | undefined, success: boolean) => void,
): void {
  // engine.io answers before Express, so the desktop Host check is repeated here.
  const ok =
    isDesktopHostAllowed(req.headers.host) &&
    (isAllowedOrigin(req.headers.origin, req.headers.host) ||
      (!req.headers.origin && bearerToken(req.headers.authorization) !== null));
  if (!ok) return callback('origin not allowed', false);
  // Only new sessions reach here (engine.io skips it for requests that carry a sid).
  if (!allowHandshake(clientIp(req.headers, req.socket?.remoteAddress ?? ''))) {
    return callback('too many connections', false);
  }
  callback(null, true);
}

const handshakeBuckets = new Map<string, TokenBucket>();

/** Spend one handshake from the address's budget (security round 2, DS-8). */
export function allowHandshake(ip: string, now: () => number = Date.now): boolean {
  let bucket = handshakeBuckets.get(ip);
  if (bucket) {
    handshakeBuckets.delete(ip); // re-inserted below: most recently used last
  } else {
    bucket = new TokenBucket(HANDSHAKE_BUDGET.rate, HANDSHAKE_BUDGET.burst, now);
    if (handshakeBuckets.size >= MAX_HANDSHAKE_BUCKETS) {
      handshakeBuckets.delete(handshakeBuckets.keys().next().value as string);
    }
  }
  handshakeBuckets.set(ip, bucket);
  return bucket.take();
}

/** Tests: forget every address's handshake budget. */
export function resetHandshakeBudgets(): void {
  handshakeBuckets.clear();
}

/**
 * The API token of a non-browser socket (the desktop app's sync relay), from its
 * `Authorization: Bearer` handshake header. Browsers cannot set headers on a
 * websocket, so this never comes from a page.
 */
export function bearerToken(header: string | string[] | undefined): string | null {
  const value = Array.isArray(header) ? header[0] : header;
  const match = value ? /^Bearer\s+(\S+)$/i.exec(value.trim()) : null;
  return match ? match[1] : null;
}

/** Proxy hops in front of the server, as for Express `trust proxy` (TRUST_PROXY_HOPS). */
let trustProxyHops = 1;

/** Set from the validated TRUST_PROXY_HOPS (the gateway does this at construction). */
export function configureTrustProxy(hops: number | undefined): void {
  trustProxyHops = Number.isInteger(hops) && (hops as number) >= 0 ? (hops as number) : 1;
}

/**
 * The client's address bucket for connection caps, by the same rule as Express's
 * `trust proxy` with a hop count (security round 2, AU-12): with N trusted hops the
 * client is the N-th address counted back from the socket's own, through
 * X-Forwarded-For. With 0 hops (self-host without a proxy, desktop) the header is
 * ignored, so it can't be forged to dodge the caps. IPv6 is bucketed by /64, like
 * the login throttle, so one host can't rotate through its own addresses.
 */
export function clientIp(
  headers: Record<string, string | string[] | undefined>,
  address: string,
): string {
  const xff = headers['x-forwarded-for'];
  const raw = Array.isArray(xff) ? xff.join(',') : xff;
  const forwarded = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .reverse();
  const chain = [address, ...forwarded];
  return ipBucket(chain[Math.min(trustProxyHops, chain.length - 1)] || address);
}

// --- payload shapes ----------------------------------------------------------

function coord(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_COORD;
}

function relayId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_RELAY_ID_LENGTH;
}

function idList(v: unknown): string[] | null {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_SELECTION_IDS || !v.every(relayId)) return null;
  return v as string[];
}

/** A cursor sample `{x, y}`, or null when malformed. */
export function parseCursor(body: unknown): { x: number; y: number } | null {
  const b = body as { x?: unknown; y?: unknown } | null;
  return b && coord(b.x) && coord(b.y) ? { x: b.x, y: b.y } : null;
}

/** A laser sample `{x, y, end?}`, or null when malformed. */
export function parseLaser(body: unknown): { x: number; y: number; end: boolean } | null {
  const b = body as { x?: unknown; y?: unknown; end?: unknown } | null;
  return b && coord(b.x) && coord(b.y) ? { x: b.x, y: b.y, end: b.end === true } : null;
}

/** A selection `{tableIds, relationshipIds, columnId?}` with capped id lists, or null. */
export function parseSelection(
  body: unknown,
): { tableIds: string[]; relationshipIds: string[]; columnId?: string } | null {
  const b = body as { tableIds?: unknown; relationshipIds?: unknown; columnId?: unknown } | null;
  if (!b || typeof b !== 'object') return null;
  const tableIds = idList(b.tableIds);
  const relationshipIds = idList(b.relationshipIds);
  if (!tableIds || !relationshipIds) return null;
  if (b.columnId !== undefined && b.columnId !== null && !relayId(b.columnId)) return null;
  return {
    tableIds,
    relationshipIds,
    ...(typeof b.columnId === 'string' ? { columnId: b.columnId } : {}),
  };
}

/** A presenting state `{frameId|null, step?}`, or null when malformed. */
export function parsePresent(body: unknown): { frameId: string | null; step: number } | null {
  const b = body as { frameId?: unknown; step?: unknown } | null;
  if (!b || typeof b !== 'object') return null;
  if (b.frameId !== null && b.frameId !== undefined && !relayId(b.frameId)) return null;
  const step = Number.isInteger(b.step) ? Math.max(0, Math.min(50, b.step as number)) : 0;
  return { frameId: typeof b.frameId === 'string' ? b.frameId : null, step };
}

// --- rate limiting -----------------------------------------------------------

/** A classic token bucket: `rate` tokens per second, holding at most `burst`. */
export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(
    private readonly rate: number,
    private readonly burst: number,
    private readonly now: () => number = Date.now,
  ) {
    this.tokens = burst;
    this.last = now();
  }

  /** Spend one token if there is one. */
  take(): boolean {
    this.refill();
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }

  /** Milliseconds until the next token is available (0 when one is). */
  msUntilNext(): number {
    this.refill();
    return this.tokens >= 1 ? 0 : Math.ceil(((1 - this.tokens) / this.rate) * 1000);
  }

  private refill(): void {
    const t = this.now();
    this.tokens = Math.min(this.burst, this.tokens + ((t - this.last) / 1000) * this.rate);
    this.last = t;
  }
}

/**
 * Per-socket relay limiter. Over budget, a sample is dropped, unless it is state the
 * room must end up with (the latest selection, presenting state, laser release):
 * those are coalesced and the latest one is sent once a token frees up.
 */
export class RelayLimiter {
  private readonly buckets = new Map<RelayKind, TokenBucket>();
  private readonly pending = new Map<RelayKind, () => void>();
  private readonly timers = new Map<RelayKind, NodeJS.Timeout>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Send now if within budget; otherwise drop it, or keep it as the trailing value. */
  relay(kind: RelayKind, send: () => void, trailing: boolean): boolean {
    if (!this.pending.has(kind) && this.bucket(kind).take()) {
      send();
      return true;
    }
    if (trailing) {
      this.pending.set(kind, send);
      this.schedule(kind);
    }
    return false;
  }

  /** Stop any pending trailing sends (socket gone). */
  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.pending.clear();
  }

  private schedule(kind: RelayKind): void {
    if (this.timers.has(kind)) return;
    const timer = setTimeout(
      () => {
        this.timers.delete(kind);
        const send = this.pending.get(kind);
        if (!send) return;
        if (this.bucket(kind).take()) {
          this.pending.delete(kind);
          send();
        } else {
          this.schedule(kind);
        }
      },
      Math.max(1, this.bucket(kind).msUntilNext()),
    );
    timer.unref?.();
    this.timers.set(kind, timer);
  }

  private bucket(kind: RelayKind): TokenBucket {
    let bucket = this.buckets.get(kind);
    if (!bucket) {
      const { rate, burst } = RELAY_BUDGETS[kind];
      bucket = new TokenBucket(rate, burst, this.now);
      this.buckets.set(kind, bucket);
    }
    return bucket;
  }
}
