import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { ByteBudget, largeBodyGate, type LargeBodyGateDeps, type LargeBodyIdentity } from './large-body-gate';

/** Security round 2, DS-2: large bodies are admitted before they are buffered. */
describe('largeBodyGate', () => {
  const opts = { budgetBytes: 100, perCaller: 2, timeoutMs: 1000 };
  let identity: LargeBodyIdentity | null;
  let writable: boolean;
  const deps: LargeBodyGateDeps = {
    identify: async () => identity,
    canWrite: async () => writable,
  };

  beforeEach(() => {
    identity = { userId: 'u1', tokenProjectId: null, readOnly: false };
    writable = true;
  });

  const reqOf = (over: Partial<{ url: string; length: string | undefined; cookie: string; share: string; method: string }> = {}) =>
    Object.assign(new EventEmitter(), {
      method: over.method ?? 'POST',
      originalUrl: over.url ?? '/api/projects/p1/batch',
      headers: {
        ...(over.length === undefined && 'length' in over ? {} : { 'content-length': over.length ?? '10' }),
        ...(over.cookie ? { cookie: over.cookie } : {}),
        ...(over.share ? { 'x-share-token': over.share } : {}),
      },
      complete: false,
      destroy: jest.fn(),
    }) as unknown as Request;
  const resOf = () => {
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200,
      headers: {} as Record<string, string>,
      body: undefined as unknown,
      status(code: number) {
        res.statusCode = code;
        return res;
      },
      json(body: unknown) {
        res.body = body;
        return res;
      },
      setHeader(k: string, v: string) {
        res.headers[k] = v;
      },
    });
    return res;
  };
  const run = async (gate: ReturnType<typeof largeBodyGate>, req: Request, res = resOf()) => {
    const next = jest.fn();
    gate(req, res as unknown as Response, next);
    await new Promise((r) => setImmediate(r));
    return { res, next };
  };

  it('admits a signed-in writer and releases its bytes when the response ends', async () => {
    const budget = new ByteBudget(100, 2);
    const { res, next } = await run(largeBodyGate(deps, opts, budget), reqOf({ length: '60' }));
    expect(next).toHaveBeenCalledWith();
    expect(budget.inFlight).toBe(60);
    res.emit('finish');
    expect(budget.inFlight).toBe(0);
  });

  it('refuses an anonymous caller, a freshly minted guest and a chunked body', async () => {
    identity = { userId: null, tokenProjectId: null, readOnly: false };
    const gate = largeBodyGate(deps, opts);
    expect((await run(gate, reqOf())).res.statusCode).toBe(401);
    expect((await run(gate, reqOf({ length: undefined }))).res.statusCode).toBe(411);
    // A guest cookie the browser already had is an identity.
    const guest = 'g'.repeat(32);
    expect((await run(gate, reqOf({ cookie: `dd_guest=${guest}` }))).next).toHaveBeenCalledWith();
  });

  it('404s a project the caller cannot write, or outside a project-scoped token', async () => {
    writable = false;
    expect((await run(largeBodyGate(deps, opts), reqOf())).res.statusCode).toBe(404);
    writable = true;
    identity = { userId: 'u1', tokenProjectId: 'other', readOnly: false };
    expect((await run(largeBodyGate(deps, opts), reqOf())).res.statusCode).toBe(404);
    identity = null;
    expect((await run(largeBodyGate(deps, opts), reqOf())).res.statusCode).toBe(401);
  });

  it('503s past the byte budget or the per-caller count, and counts a request once', async () => {
    const budget = new ByteBudget(100, 2);
    const gate = largeBodyGate(deps, opts, budget);
    const first = reqOf({ length: '30' });
    await run(gate, first);
    await run(gate, first); // the same request through a second (prefix) mount
    expect(budget.inFlight).toBe(30);
    await run(gate, reqOf({ length: '30' }));
    const third = await run(gate, reqOf({ length: '10' }));
    expect(third.res.statusCode).toBe(503);
    expect(third.res.headers['Retry-After']).toBe('5');
    identity = { userId: 'u2', tokenProjectId: null, readOnly: false };
    expect((await run(gate, reqOf({ length: '50' }))).res.statusCode).toBe(503);
  });

  it('ends a body that does not arrive in time', async () => {
    jest.useFakeTimers();
    try {
      const req = reqOf();
      const gate = largeBodyGate(deps, { ...opts, timeoutMs: 50 });
      const next = jest.fn();
      const res = resOf();
      gate(req, res as unknown as Response, next);
      await jest.advanceTimersByTimeAsync(0);
      expect(next).toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(60);
      expect(res.statusCode).toBe(408);
      expect(req.destroy).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('lets reads through untouched', async () => {
    identity = null;
    expect((await run(largeBodyGate(deps, opts), reqOf({ method: 'GET' }))).next).toHaveBeenCalledWith();
  });
});
