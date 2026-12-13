import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { gzip } from 'node:zlib';

/** Bodies smaller than this go out as they are (gzip would not pay for itself). */
const MIN_GZIP_BYTES = 1024;
/** JSON written in pieces is collected up to this size; past it, it streams uncompressed. */
const MAX_BUFFERED_BYTES = 16 * 1024 * 1024;

/**
 * Gzip a buffered JSON answer when the caller accepts it (perf round 2, PM-15). The MCP
 * transport answers with `writeHead(...).end(body)` (JSON responses are on), so the
 * status line is held back until `end` shows the whole body; the body is compressed off
 * the main thread and sent with the right headers. Anything written in pieces (an event
 * stream) flushes the held status line and passes through untouched.
 */
export function gzipResponses(req: IncomingMessage, res: ServerResponse): void {
  if (!/\bgzip\b/i.test(String(req.headers['accept-encoding'] ?? ''))) return;
  const originalWriteHead = res.writeHead.bind(res) as (status: number, headers?: OutgoingHttpHeaders) => ServerResponse;
  const originalWrite = res.write.bind(res);
  const originalEnd = res.end.bind(res) as (chunk?: unknown, cb?: () => void) => ServerResponse;
  let held: { status: number; headers: OutgoingHttpHeaders } | null = null;
  /** Pieces of a JSON body written before `end`, kept to compress as one. */
  let pieces: Buffer[] | null = null;
  let piecesBytes = 0;
  const heldType = (): string =>
    String(
      (held ? Object.entries(held.headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1] : undefined) ??
        res.getHeader('content-type') ??
        '',
    );
  const toBuffer = (chunk: unknown, encoding?: unknown): Buffer | null =>
    typeof chunk === 'string'
      ? Buffer.from(chunk, typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8')
      : chunk instanceof Uint8Array
        ? Buffer.from(chunk)
        : null;

  const flushHead = (extra: OutgoingHttpHeaders = {}, drop: string[] = []): void => {
    if (!held) return;
    const headers: OutgoingHttpHeaders = { ...held.headers };
    for (const name of Object.keys(headers)) {
      if (drop.includes(name.toLowerCase())) delete headers[name];
    }
    Object.assign(headers, extra);
    const { status } = held;
    held = null;
    originalWriteHead(status, headers);
  };

  res.writeHead = ((status: number, ...rest: unknown[]) => {
    // writeHead(status, [statusMessage], [headers]); only the plain form is held back.
    const headers = rest.find((r) => r && typeof r === 'object' && !Array.isArray(r)) as OutgoingHttpHeaders | undefined;
    if (rest.some((r) => typeof r === 'string' || Array.isArray(r))) {
      return (originalWriteHead as (...a: unknown[]) => ServerResponse)(status, ...rest);
    }
    held = { status, headers: headers ?? {} };
    return res;
  }) as ServerResponse['writeHead'];

  res.write = ((...args: Parameters<ServerResponse['write']>) => {
    const piece = toBuffer(args[0], args[1]);
    // A JSON answer written in pieces is collected and compressed at `end`.
    if (held && piece && heldType().includes('json') && piecesBytes + piece.length <= MAX_BUFFERED_BYTES) {
      (pieces ??= []).push(piece);
      piecesBytes += piece.length;
      const cb = args.find((a) => typeof a === 'function') as (() => void) | undefined;
      cb?.();
      return true;
    }
    flushHead();
    if (pieces) {
      originalWrite(Buffer.concat(pieces));
      pieces = null;
    }
    return originalWrite(...args);
  }) as ServerResponse['write'];

  res.end = ((chunk?: unknown, encoding?: unknown, cb?: unknown) => {
    const last = typeof chunk === 'function' ? null : toBuffer(chunk, encoding);
    const body = pieces ? Buffer.concat(last ? [...pieces, last] : pieces) : last;
    pieces = null;
    const type = heldType();
    const done = [chunk, encoding, cb].find((a) => typeof a === 'function') as (() => void) | undefined;
    if (!body || body.length < MIN_GZIP_BYTES || res.headersSent || !type.includes('json')) {
      flushHead();
      return originalEnd(body ?? undefined, done);
    }
    gzip(body, { level: 6 }, (err, zipped) => {
      if (err) {
        flushHead();
        originalEnd(body, done);
        return;
      }
      const extra = { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Content-Length': String(zipped.length) };
      if (held) flushHead(extra, ['content-length']);
      else for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
      originalEnd(zipped, done);
    });
    return res;
  }) as ServerResponse['end'];
}
