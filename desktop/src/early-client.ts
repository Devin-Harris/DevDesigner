import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { net, session } from 'electron';

const TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/** How long nothing may be under way before interception ends. */
const QUIET_MS = 1000;

/** `body`, calling `done` once it was read to its end, failed or was given up. */
export function whenRead(body: ReadableStream<Uint8Array>, done: () => void): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done: ended, value } = await reader.read();
        if (!ended) return controller.enqueue(value);
        controller.close();
      } catch (err) {
        controller.error(err);
      }
      done();
    },
    async cancel(reason) {
      done();
      await reader.cancel(reason);
    },
  });
}

/** A request for the server itself rather than for one of the client's files. */
export function isServerPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/') || pathname.startsWith('/socket.io');
}

/** The client file a path names, or null when it would leave the client folder. */
export function clientFile(clientDir: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const file = normalize(join(clientDir, decoded));
  return file.startsWith(clientDir + sep) ? file : null;
}

/**
 * Opens the page while the local server is still starting. Until then nothing listens on the
 * app's origin, so this answers for it inside the window's session: the client's files from
 * disk, with the headers the server gives them (server/src/platform/http/desktop-client.ts).
 * API calls wait. Once the server is up and the window signed in, `handOver` passes them on, and
 * this steps aside for good at the first quiet moment: Electron drops the answers still due
 * when interception ends, so it never ends with one under way.
 */
export class EarlyClient {
  private release!: () => void;
  private readonly released = new Promise<void>((resolve) => (this.release = resolve));
  private serverUp = false;
  /** Requests being answered, their bodies included. */
  private underWay = 0;
  private leaving: NodeJS.Timeout | undefined;

  constructor(
    private readonly origin: string,
    private readonly clientDir: string,
  ) {}

  start(): void {
    session.defaultSession.protocol.handle('http', (request) => this.answer(request));
  }

  /** From here on every request goes to the server. */
  handOver(): void {
    this.serverUp = true;
    this.release();
    this.leaveWhenQuiet();
  }

  private leaveWhenQuiet(): void {
    clearTimeout(this.leaving);
    if (!this.serverUp || this.underWay) return;
    this.leaving = setTimeout(() => session.defaultSession.protocol.unhandle('http'), QUIET_MS);
  }

  private async answer(request: Request): Promise<Response> {
    this.underWay += 1;
    clearTimeout(this.leaving);
    let finished = false;
    const done = (): void => {
      if (finished) return;
      finished = true;
      this.underWay -= 1;
      this.leaveWhenQuiet();
    };
    try {
      const response = await this.respond(request);
      if (!response.body) {
        done();
        return response;
      }
      return new Response(whenRead(response.body, done), response);
    } catch (err) {
      done();
      throw err;
    }
  }

  private async respond(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const own = url.origin === this.origin;
    if (own && !this.serverUp) {
      if (!isServerPath(url.pathname)) return this.file(url.pathname);
      await this.released;
    }
    // With the window's cookies, like the request the page made.
    return net.fetch(request, { bypassCustomProtocolHandlers: true, credentials: 'include' });
  }

  private async file(pathname: string): Promise<Response> {
    const wanted = clientFile(this.clientDir, pathname);
    const body = wanted && extname(wanted) ? await readFile(wanted).catch(() => null) : null;
    // Anything that is not a file is a page of the client, which routes it itself.
    const type = body ? (TYPES[extname(wanted!).toLowerCase()] ?? 'application/octet-stream') : TYPES['.html'];
    const content = body ?? (await readFile(join(this.clientDir, 'index.html')));
    return new Response(new Uint8Array(content), {
      headers: {
        'Content-Type': type,
        'Cache-Control': 'no-cache',
        'Content-Security-Policy': "object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
}
