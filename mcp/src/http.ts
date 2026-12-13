// Remote MCP over Streamable HTTP (stateless). `POST /mcp` with a JSON-RPC message and
// `Authorization: Bearer dd_...`; the token is passed straight to the backend API, so
// permissions are exactly the token owner's. A fresh MCP server is built per request;
// the API client (its caches) and the undo journal are kept per token (SessionCache),
// so nothing is shared between different tokens.

import { createHash } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { baseHeaders, DevDesignerApi, normalizeApiUrl, runWithCallerIp } from './api';
import { gzipResponses } from './gzip-response';
import { Journal } from './journal';
import { createServer } from './server';

const MAX_BODY_BYTES = 30 * 1024 * 1024; // room for a base64 image (5 MB file) and JSON overhead

/**
 * Limits of the remote front door (security round 2, DS-6 / DS-7). Every value can be
 * overridden for tests; the defaults suit one shared instance.
 */
export interface FrontDoorLimits {
  /** Requests handled at once across every caller; more get 503. */
  maxConcurrent: number;
  /** Requests one token runs at once (agents call tools in parallel); more wait in line. */
  perTokenConcurrent: number;
  /** Requests one token may have waiting; more get 429. */
  perTokenQueue: number;
  /** Token bucket per token: sustained requests per second and burst. */
  perTokenRate: number;
  perTokenBurst: number;
  /** Failed token checks one address may make per minute; more get 429. */
  badTokensPerMinute: number;
  /** A request still running after this long is answered with 504 and dropped. */
  timeoutMs: number;
  /** How long a token check is trusted (ok / refused). */
  verifiedTtlMs: number;
  refusedTtlMs: number;
}

export const DEFAULT_LIMITS: FrontDoorLimits = {
  maxConcurrent: 32,
  perTokenConcurrent: 4,
  perTokenQueue: 16,
  perTokenRate: 5,
  perTokenBurst: 40,
  badTokensPerMinute: 20,
  timeoutMs: 120_000,
  verifiedTtlMs: 60_000,
  refusedTtlMs: 10_000,
};

/** A map that forgets its oldest entries past `max` (so no caller can grow it forever). */
class BoundedMap<V> extends Map<string, V> {
  constructor(private readonly max: number) {
    super();
  }
  override set(key: string, value: V): this {
    if (this.has(key)) this.delete(key);
    super.set(key, value);
    while (this.size > this.max) this.delete(this.keys().next().value as string);
    return this;
  }
}

/**
 * One API client and undo journal per token (perf round 2, PM-2): every request used
 * to build both afresh, so nothing was cached between calls (no 304s, no image cache)
 * and undo was always empty. Keyed by the token's SHA-256, so callers never share one.
 * Idle entries expire after 30 minutes, at most 200 are kept, and the least recently
 * used go first when their caches together pass the byte budget. A 401 from the API or
 * a refused token check drops the token's entry.
 */
export class SessionCache {
  private readonly entries = new Map<string, { api: DevDesignerApi; journal: Journal; lastUsed: number }>();

  constructor(
    private readonly apiUrl: string,
    private readonly maxEntries = 200,
    private readonly idleMs = 30 * 60_000,
    private readonly maxBytes = 512 * 1024 * 1024,
  ) {}

  get(token: string): { api: DevDesignerApi; journal: Journal } {
    const key = hashOf(token);
    const now = Date.now();
    this.sweep(now);
    let entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
    } else {
      entry = {
        api: new DevDesignerApi({ baseUrl: this.apiUrl, token, onUnauthorized: () => this.drop(token) }),
        journal: new Journal(),
        lastUsed: now,
      };
    }
    entry.lastUsed = now;
    this.entries.set(key, entry);
    while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value as string);
    return entry;
  }

  drop(token: string): void {
    this.entries.delete(hashOf(token));
  }

  get size(): number {
    return this.entries.size;
  }

  private sweep(now: number): void {
    let bytes = 0;
    for (const [key, e] of this.entries) {
      if (now - e.lastUsed > this.idleMs) this.entries.delete(key);
      else bytes += e.api.cacheBytes() + e.journal.bytes();
    }
    for (const [key, e] of this.entries) {
      if (bytes <= this.maxBytes) break;
      bytes -= e.api.cacheBytes() + e.journal.bytes();
      this.entries.delete(key);
    }
  }
}

/** Per-key concurrency with a short line: `acquire` resolves with a release, or null when the line is full. */
class KeyedSemaphore {
  private readonly running = new Map<string, number>();
  private readonly waiting = new Map<string, Array<() => void>>();
  constructor(
    private readonly limit: number,
    private readonly queue: number,
  ) {}
  async acquire(key: string): Promise<(() => void) | null> {
    const now = this.running.get(key) ?? 0;
    if (now >= this.limit) {
      const line = this.waiting.get(key) ?? [];
      if (line.length >= this.queue) return null;
      await new Promise<void>((resolve) => {
        line.push(resolve);
        this.waiting.set(key, line);
      });
    } else {
      this.running.set(key, now + 1);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.get(key)?.shift();
      if (next) {
        // The slot passes straight to the next in line.
        if (!this.waiting.get(key)?.length) this.waiting.delete(key);
        next();
        return;
      }
      const left = (this.running.get(key) ?? 1) - 1;
      if (left > 0) this.running.set(key, left);
      else this.running.delete(key);
    };
  }
}

/** The caller's address: the socket's, or the client's as seen by `hops` trusted proxies. */
export function callerIp(req: IncomingMessage, hops: number): string {
  const xff = req.headers['x-forwarded-for'];
  const forwarded = (Array.isArray(xff) ? xff.join(',') : (xff ?? ''))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const chain = [req.socket.remoteAddress ?? 'unknown', ...forwarded.reverse()];
  const ip = chain[Math.min(Math.max(0, hops), chain.length - 1)];
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');

/** Ask the API who a token belongs to (`GET /auth/me` answers null for a bad token). */
async function verifyWithApi(apiUrl: string, token: string): Promise<boolean> {
  const response = await fetch(`${normalizeApiUrl(apiUrl)}/auth/me`, { headers: baseHeaders(token) });
  if (!response.ok) return false;
  const me = (await response.json().catch(() => null)) as { id?: unknown } | null;
  return !!me && typeof me === 'object' && typeof me.id === 'string';
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

function rpcError(res: ServerResponse, status: number, code: number, message: string, headers = {}): void {
  send(res, status, { jsonrpc: '2.0', error: { code, message }, id: null }, headers);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new Error('Request body too large.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Error('Request body too large.');
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** The bearer token of a request (`Authorization: Bearer x`, or `X-Api-Token: x`). */
export function tokenOf(req: IncomingMessage): string | null {
  const auth = req.headers.authorization;
  const m = auth ? /^Bearer\s+(\S+)$/i.exec(auth.trim()) : null;
  const header = req.headers['x-api-token'];
  return m?.[1] ?? (typeof header === 'string' && header.trim() ? header.trim() : null);
}

/**
 * The remote MCP request handler. Before anything is read from the body (security round
 * 2, DS-7) the token is checked with the API (cached), so a stranger can't make this
 * host buffer and parse 30 MB; then a global cap, a per-token line and bucket, and a
 * timeout keep one caller from starving the rest.
 */
export function mcpHandler(options: {
  apiUrl: string;
  limits?: Partial<FrontDoorLimits>;
  verify?: (token: string) => Promise<boolean>;
  trustProxyHops?: number;
}): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const verify = options.verify ?? ((token: string) => verifyWithApi(options.apiUrl, token));
  const hops = options.trustProxyHops ?? 0;
  const verdicts = new BoundedMap<{ ok: boolean; until: number }>(10_000);
  const pendingChecks = new Map<string, Promise<boolean>>();
  const badTokens = new BoundedMap<{ count: number; windowStart: number }>(10_000);
  const buckets = new BoundedMap<{ tokens: number; at: number }>(10_000);
  const perToken = new KeyedSemaphore(limits.perTokenConcurrent, limits.perTokenQueue);
  const sessions = new SessionCache(options.apiUrl);
  let running = 0;

  const tokenOk = async (token: string): Promise<boolean> => {
    const key = hashOf(token);
    const now = Date.now();
    const known = verdicts.get(key);
    if (known && known.until > now) return known.ok;
    let check = pendingChecks.get(key);
    if (!check) {
      check = verify(token).finally(() => pendingChecks.delete(key));
      pendingChecks.set(key, check);
    }
    const ok = await check;
    verdicts.set(key, { ok, until: Date.now() + (ok ? limits.verifiedTtlMs : limits.refusedTtlMs) });
    return ok;
  };

  const tooManyBadTokens = (ip: string): boolean => {
    const now = Date.now();
    const entry = badTokens.get(ip);
    if (!entry || now - entry.windowStart > 60_000) return false;
    return entry.count >= limits.badTokensPerMinute;
  };
  const noteBadToken = (ip: string): void => {
    const now = Date.now();
    const entry = badTokens.get(ip);
    if (!entry || now - entry.windowStart > 60_000) badTokens.set(ip, { count: 1, windowStart: now });
    else entry.count++;
  };

  const takeFromBucket = (key: string): boolean => {
    const now = Date.now();
    const b = buckets.get(key) ?? { tokens: limits.perTokenBurst, at: now };
    b.tokens = Math.min(limits.perTokenBurst, b.tokens + ((now - b.at) / 1000) * limits.perTokenRate);
    b.at = now;
    const ok = b.tokens >= 1;
    if (ok) b.tokens -= 1;
    buckets.set(key, b);
    return ok;
  };

  return async (req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    try {
      if (path === '/health' || path === '/') {
        send(res, 200, { ok: true, name: 'devdesigner-mcp', endpoint: '/mcp' });
        return;
      }
      if (path !== '/mcp') {
        send(res, 404, { error: 'Not found. The MCP endpoint is POST /mcp.' });
        return;
      }
      if (req.method !== 'POST') {
        rpcError(res, 405, -32000, 'Method not allowed. Send MCP messages with POST /mcp.', {
          Allow: 'POST',
        });
        return;
      }
      const token = tokenOf(req);
      if (!token) {
        rpcError(
          res,
          401,
          -32001,
          'Missing API token. Send "Authorization: Bearer dd_..." (create one in DevDesigner: Account > API tokens).',
          { 'WWW-Authenticate': 'Bearer' },
        );
        return;
      }
      const ip = callerIp(req, hops);
      if (tooManyBadTokens(ip)) {
        rpcError(res, 429, -32000, 'Too many requests with invalid tokens; wait a minute.', { 'Retry-After': '60' });
        return;
      }
      let ok: boolean;
      try {
        ok = await runWithCallerIp(ip, () => tokenOk(token));
      } catch {
        rpcError(res, 502, -32603, 'Could not reach the DevDesigner API to check the token.');
        return;
      }
      if (!ok) {
        sessions.drop(token);
        noteBadToken(ip);
        rpcError(res, 401, -32001, 'Invalid or revoked API token.', { 'WWW-Authenticate': 'Bearer error="invalid_token"' });
        return;
      }
      const key = hashOf(token);
      if (!takeFromBucket(key)) {
        rpcError(res, 429, -32000, 'Too many requests for this token; slow down.', { 'Retry-After': '1' });
        return;
      }
      const release = await perToken.acquire(key);
      if (!release) {
        rpcError(res, 429, -32000, 'Too many requests in flight for this token.', { 'Retry-After': '1' });
        return;
      }
      // Only running requests count against the global cap (a token's line doesn't).
      if (running >= limits.maxConcurrent) {
        release();
        rpcError(res, 503, -32000, 'The server is busy; retry shortly.', { 'Retry-After': '1' });
        return;
      }
      running++;
      try {
        let body: unknown;
        try {
          body = await readJson(req);
        } catch (err) {
          rpcError(res, 400, -32700, `Invalid JSON body: ${(err as Error).message}`);
          return;
        }
        await runWithCallerIp(ip, () => serve(req, res, body, sessions.get(token), limits.timeoutMs));
      } finally {
        running--;
        release();
      }
    } catch (err) {
      console.error('MCP request failed:', err);
      if (!res.headersSent) rpcError(res, 500, -32603, 'Internal server error.');
    }
  };
}

/** Run one MCP message through a fresh server (nothing shared between callers). */
async function serve(
  req: IncomingMessage,
  res: ServerResponse,
  body: unknown,
  session: { api: DevDesignerApi; journal: Journal },
  timeoutMs: number,
): Promise<void> {
  // A fresh MCP server per message (the protocol layer is stateless); the token's API
  // client and undo journal carry over between messages.
  const server = createServer(session.api, session.journal);
  gzipResponses(req, res);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const done = new Promise<void>((resolve) => res.on('close', resolve));
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  const timer = setTimeout(() => {
    if (!res.headersSent) rpcError(res, 504, -32000, `The request took longer than ${timeoutMs / 1000} s.`);
    else res.destroy();
  }, timeoutMs);
  timer.unref?.();
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
    // Hold the slot until the answer is out (or the timeout ended it).
    if (!res.writableEnded) await done;
  } finally {
    clearTimeout(timer);
  }
}

export async function startHttp(options: { port: number; apiUrl: string }): Promise<void> {
  // Remote callers must not be able to read this machine's files or reach its network.
  process.env.DEVDESIGNER_MCP_REMOTE = '1';
  const hops = Number(process.env.TRUST_PROXY_HOPS ?? 0);

  const httpServer = createHttpServer(
    mcpHandler({ apiUrl: options.apiUrl, trustProxyHops: Number.isFinite(hops) ? hops : 0 }),
  );
  // Slow senders can't hold a connection open forever either.
  httpServer.requestTimeout = 60_000;
  httpServer.headersTimeout = 20_000;

  // No host: Node binds the dual-stack wildcard (IPv6 + IPv4), which hosts such as Railway
  // need when their proxy reaches the service over an IPv6 private network.
  await new Promise<void>((resolve) => httpServer.listen(options.port, resolve));
  console.error(
    `DevDesigner MCP server ready (HTTP) on port ${options.port} (PORT=${process.env.PORT ?? "unset"}), POST /mcp, API ${options.apiUrl}`,
  );
}
