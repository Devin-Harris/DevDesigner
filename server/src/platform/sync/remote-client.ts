import type {
  CurrentUserResponse,
  ProjectExportFile,
  ProjectRevisionsResponse,
  ProjectSummary,
} from '@devdesigner/shared';

/** The remote could not be reached at all (offline, DNS, refused): not an error state. */
export class RemoteUnreachableError extends Error {}

/** The remote answered with a failure. */
export class RemoteHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Accepts an origin or an API base and returns the API base (…/api, no trailing slash). */
export function normalizeRemoteUrl(input: string): string {
  const url = new URL(input.trim());
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('The remote URL must be http(s).');
  }
  // The API token travels with every request: plain http only to this machine or a
  // local test name (security round 2, AU-13).
  if (url.protocol === 'http:' && !cleartextAllowed(url.hostname)) {
    throw new Error('Use https for a remote server (plain http only works on this machine or a local network).');
  }
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = path.endsWith('/api') ? path : `${path}/api`;
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

/**
 * Hosts a token may be sent to over plain http: this machine (loopback, `.localhost`),
 * local names (`.local`, `.test`), and private-network address literals (10/8, 172.16/12,
 * 192.168/16, 100.64/10 as used by Tailscale, IPv6 ULA), so a server self-hosted on the
 * LAN keeps working. Any other host must use https (security round 2, AU-13).
 */
export function cleartextAllowed(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || host === '::1' || /\.(localhost|local|test)$/.test(host)) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  return /^f[cd][0-9a-f]{0,2}:/.test(host);
}

/** The server origin (for the realtime socket) from an API base. */
export function remoteOrigin(apiBase: string): { origin: string; path: string } {
  const url = new URL(apiBase);
  const prefix = url.pathname.replace(/\/api$/, '');
  return { origin: url.origin, path: `${prefix}/socket.io` };
}

/** A raw HTTP answer from the remote, passed through to the desktop page. */
export interface ForwardedResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

/** Response headers worth passing back to the page. */
const PASS_HEADERS = [
  'content-type',
  'etag',
  'cache-control',
  'content-disposition',
  'retry-after',
];

/** Servers seen without GET /projects/revisions (older versions): they get the project lists. */
const withoutRevisionsRoute = new Set<string>();

/** Minimal client for a remote DevDesigner API, authenticated with an API token. */
export class RemoteClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  me(): Promise<CurrentUserResponse | null> {
    return this.request('GET', '/auth/me');
  }

  /** Every project the token's account owns (archived ones too). */
  async listProjects(): Promise<ProjectSummary[]> {
    const [active, archived] = await Promise.all([
      this.request<ProjectSummary[]>('GET', '/projects?archived=false'),
      this.request<ProjectSummary[]>('GET', '/projects?archived=true'),
    ]);
    return [...active, ...archived];
  }

  /**
   * The revision of every project the token's account owns: one small GET (perf round 2,
   * RP5.2). A server without the route answers from the two project lists, as before.
   */
  async revisions(): Promise<Map<string, number>> {
    if (!withoutRevisionsRoute.has(this.baseUrl)) {
      try {
        const res = await this.request<ProjectRevisionsResponse>('GET', '/projects/revisions');
        if (res && typeof res.revisions === 'object') return new Map(Object.entries(res.revisions));
      } catch (err) {
        // An older server reads "revisions" as a project id: 400/403/404.
        if (!(err instanceof RemoteHttpError) || ![400, 403, 404].includes(err.status)) throw err;
      }
      withoutRevisionsRoute.add(this.baseUrl);
    }
    return new Map((await this.listProjects()).map((p) => [p.id, p.revision ?? 0]));
  }

  /**
   * The project as an export file. Images whose sha256 is in `omit` (this computer has
   * them) come without their bytes where the server supports it (RP5.2); an older server
   * ignores the list and sends everything.
   */
  exportProject(projectId: string, omit: readonly string[] = []): Promise<ProjectExportFile> {
    const query = omit.length ? `?omit=${omit.slice(0, 100).join(',')}` : '';
    return this.request('GET', `/projects/${encodeURIComponent(projectId)}/export-file${query}`);
  }

  importProject(file: ProjectExportFile): Promise<ProjectSummary> {
    return this.request('POST', '/projects/import', file);
  }

  /** Make the remote project an exact, id-preserving copy of `file`. */
  async mirrorContent(projectId: string, file: ProjectExportFile): Promise<{ revision: number }> {
    try {
      return await this.request(
        'POST',
        `/projects/${encodeURIComponent(projectId)}/mirror-content`,
        file,
      );
    } catch (err) {
      throw explainMissingRoute(err);
    }
  }

  /**
   * Pass a page request through to the remote unchanged (method, path, query, body),
   * as the token's account. `clientId` is the relay socket's id, so the remote does
   * not echo the change back to this computer.
   */
  async forward(req: {
    method: string;
    path: string;
    body?: Buffer | string;
    contentType?: string;
    ifNoneMatch?: string;
    clientId?: string | null;
  }): Promise<ForwardedResponse> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${req.path}`, {
        method: req.method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/json',
          ...(req.contentType ? { 'Content-Type': req.contentType } : {}),
          ...(req.ifNoneMatch ? { 'If-None-Match': req.ifNoneMatch } : {}),
          ...(req.clientId ? { 'X-Client-Id': req.clientId } : {}),
        },
        body: req.body,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      throw new RemoteUnreachableError(err instanceof Error ? err.message : String(err));
    }
    const headers: Record<string, string> = {};
    for (const name of PASS_HEADERS) {
      const value = res.headers.get(name);
      if (value) headers[name] = value;
    }
    return { status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) };
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(120_000),
      });
    } catch (err) {
      throw new RemoteUnreachableError(err instanceof Error ? err.message : String(err));
    }
    if (!res.ok) {
      let message = `${res.status} ${res.statusText}`;
      try {
        const data = (await res.json()) as { message?: unknown };
        if (typeof data.message === 'string') message = data.message;
      } catch {
        // Non-JSON error body.
      }
      throw new RemoteHttpError(res.status, message);
    }
    const text = await res.text();
    return (text ? JSON.parse(text) : null) as T;
  }
}

/**
 * Express's "Cannot POST …" 404 means the route itself is missing (an older server),
 * as opposed to a Nest 404 for a missing project.
 */
function explainMissingRoute(err: unknown): unknown {
  if (
    err instanceof RemoteHttpError &&
    err.status === 404 &&
    err.message.startsWith('Cannot POST')
  ) {
    return new RemoteHttpError(
      404,
      'This server runs an older DevDesigner that cannot sync with the desktop app yet. Update the server; ' +
        'your local changes are kept and are sent once it can receive them.',
    );
  }
  return err;
}
