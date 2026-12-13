import { readDelay } from './event-loop';

describe('readDelay (perf round 2, RP0.2)', () => {
  const ms = 1e6;
  const fake = (min: number, p50: number, p99: number, max: number, count = 100) => ({
    count,
    min: min * ms,
    max: max * ms,
    percentile: (p: number) => (p === 50 ? p50 : p99) * ms,
  });

  it('reports delay above the idle sampling interval', () => {
    expect(readDelay(fake(31, 31.5, 32, 240))).toEqual({ p50Ms: 0.5, p99Ms: 1, maxMs: 209 });
  });

  it('is zero for an empty window', () => {
    expect(readDelay(fake(0, 0, 0, 0, 0))).toEqual({ p50Ms: 0, p99Ms: 0, maxMs: 0 });
  });
});
