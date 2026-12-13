import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import { gzipResponses } from './gzip-response';
import { mcpHandler, SessionCache, type FrontDoorLimits } from './http';

const PING = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });

describe('remote MCP front door (security round 2, DS-7)', () => {
  let server: Server;
  let port: number;
  let verify: jest.Mock<Promise<boolean>, [string]>;

  async function start(limits: Partial<FrontDoorLimits> = {}): Promise<void> {
    verify = jest.fn(async (token: string) => token.startsWith('good'));
    server = createServer(mcpHandler({ apiUrl: 'http://127.0.0.1:1/api', verify, limits }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  }

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  const post = (token: string, body = PING): Promise<number> =>
    fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body,
    }).then(async (r) => {
      await r.text();
      return r.status;
    });

  it('refuses a bad token before reading its body, and caches the verdict', async () => {
    await start();
    expect(await post('bad-1', 'x'.repeat(2 * 1024 * 1024))).toBe(401);
    expect(await post('bad-1')).toBe(401);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(await post('good-1')).toBe(200);
    expect(await post('good-1')).toBe(200);
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('answers a large tools/list through the transport, gzipped', async () => {
    await start();
    const r = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer good-list',
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Accept-Encoding': 'gzip',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-encoding')).toBe('gzip');
    const json = (await r.json()) as { result: { tools: unknown[] } };
    expect(json.result.tools.length).toBeGreaterThan(20);
  });

  it('slows down an address that keeps trying bad tokens', async () => {
    await start({ badTokensPerMinute: 3 });
    for (let i = 0; i < 3; i++) expect(await post(`bad-${i}`)).toBe(401);
    expect(await post('bad-next')).toBe(429);
    expect(verify).toHaveBeenCalledTimes(3);
  });

  it('limits each token with a bucket', async () => {
    await start({ perTokenBurst: 2, perTokenRate: 0.001 });
    expect(await post('good-a')).not.toBe(429);
    expect(await post('good-a')).not.toBe(429);
    expect(await post('good-a')).toBe(429);
    expect(await post('good-b')).not.toBe(429);
  });

  it('lets one token run only so many requests at once', async () => {
    await start({ perTokenConcurrent: 1, perTokenQueue: 0 });
    // The first request holds its slot while its body is still arriving.
    const slow = request({
      host: '127.0.0.1',
      port,
      path: '/mcp',
      method: 'POST',
      headers: { Authorization: 'Bearer good-x', 'Content-Type': 'application/json', 'Content-Length': String(PING.length) },
    });
    slow.on('error', () => undefined);
    slow.write(PING.slice(0, 5));
    await new Promise((r) => setTimeout(r, 100));
    expect(await post('good-x')).toBe(429);
    expect(await post('good-y')).not.toBe(429);
    slow.destroy();
  });
});

describe('remote MCP sessions and gzip (perf round 2, PM-2 / PM-15)', () => {
  it('keeps one API client per token and drops it on a 401', () => {
    const sessions = new SessionCache('http://127.0.0.1:1/api', 2);
    const a = sessions.get('tok-a');
    expect(sessions.get('tok-a')).toBe(a);
    expect(sessions.get('tok-b')).not.toBe(a);
    sessions.drop('tok-a');
    expect(sessions.get('tok-a')).not.toBe(a);
    sessions.get('tok-c');
    expect(sessions.size).toBe(2);
  });

  it('expires idle sessions', () => {
    const sessions = new SessionCache('http://127.0.0.1:1/api', 10, 1000);
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const a = sessions.get('tok-a');
    now.mockReturnValue(1_000_000 + 2000);
    expect(sessions.get('tok-a')).not.toBe(a);
    now.mockRestore();
  });

  it('gzips a large JSON answer when the caller accepts it', async () => {
    const big = JSON.stringify({ data: 'x'.repeat(5000) });
    const server = createServer((req, res) => {
      gzipResponses(req, res);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(big);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const raw = await new Promise<{ encoding?: string; body: Buffer }>((resolve) => {
      request({ host: '127.0.0.1', port, headers: { 'Accept-Encoding': 'gzip' } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ encoding: res.headers['content-encoding'], body: Buffer.concat(chunks) }));
      }).end();
    });
    expect(raw.encoding).toBe('gzip');
    expect(gunzipSync(raw.body).toString()).toBe(big);
    expect(raw.body.length).toBeLessThan(big.length / 10);
    await new Promise((r) => server.close(r));
  });
});
