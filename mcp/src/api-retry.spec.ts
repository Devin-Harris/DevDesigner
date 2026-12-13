import { ApiError, DevDesignerApi, MAX_TRIES, retryDelayMs } from './api';

/** Timeouts and retries (perf round 2, PM-9). */
describe('DevDesignerApi retries', () => {
  const realFetch = global.fetch;
  let calls: string[];
  let replies: Array<() => Response>;

  beforeEach(() => {
    jest.useFakeTimers();
    calls = [];
    global.fetch = jest.fn(async (_url: unknown, init?: { method?: string }) => {
      calls.push(init?.method ?? 'GET');
      const next = replies.shift();
      if (!next) throw new Error('no reply');
      return next();
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    global.fetch = realFetch;
    jest.useRealTimers();
  });

  const json = (status: number, body: unknown = {}, headers: Record<string, string> = {}) => () =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const api = () => new DevDesignerApi({ baseUrl: 'http://api.test/api', token: 'dd_x' });

  it('retries a rate-limited write after Retry-After', async () => {
    replies = [json(429, { message: 'slow down' }, { 'retry-after': '1' }), json(200, { id: 't1' })];
    const done = api().post<{ id: string }>('/projects/p1/tables', {});
    await jest.advanceTimersByTimeAsync(1000);
    await expect(done).resolves.toEqual({ id: 't1' });
    expect(calls).toEqual(['POST', 'POST']);
  });

  it('retries a 503 on a GET but never on a POST that may have landed', async () => {
    replies = [json(503), json(200, [1])];
    const read = api().get('/projects');
    await jest.advanceTimersByTimeAsync(1000);
    await expect(read).resolves.toEqual([1]);

    replies = [json(503, { message: 'down' })];
    await expect(api().post('/projects', {})).rejects.toBeInstanceOf(ApiError);
    expect(calls.filter((m) => m === 'POST')).toHaveLength(1);
  });

  it('gives up after MAX_TRIES', async () => {
    replies = Array.from({ length: 5 }, () => json(429, { message: 'no' }));
    const done = api().get('/projects');
    const settled = expect(done).rejects.toThrow(/Rate limited/);
    await jest.advanceTimersByTimeAsync(20_000);
    await settled;
    expect(calls).toHaveLength(MAX_TRIES);
  });

  it('reads Retry-After seconds and caps the wait', () => {
    expect(retryDelayMs(new Response(null, { headers: { 'retry-after': '2' } }), 0)).toBe(2000);
    expect(retryDelayMs(new Response(null, { headers: { 'retry-after': '120' } }), 0)).toBe(10_000);
    expect(retryDelayMs(null, 0)).toBe(500);
    expect(retryDelayMs(null, 5)).toBe(4000);
  });
});
