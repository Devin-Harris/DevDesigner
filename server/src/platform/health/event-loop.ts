import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';

/** Event-loop delay over the last complete minute, in milliseconds (perf round 2, RP0.2). */
export interface EventLoopDelay {
  p50Ms: number;
  p99Ms: number;
  maxMs: number;
}

const WINDOW_MS = 60_000;
let histogram: IntervalHistogram | null = null;
let last: EventLoopDelay | null = null;

/**
 * Node records the whole interval between samples (the resolution, rounded up to
 * the OS timer: about 20 ms on Linux, 31 ms on Windows, for a 20 ms resolution),
 * so the window's minimum is the idle baseline and what lies above it is delay.
 */
export const readDelay = (h: Pick<IntervalHistogram, 'count' | 'min' | 'max' | 'percentile'>): EventLoopDelay => {
  const base = h.count > 0 ? h.min : 0;
  const ms = (ns: number): number => Math.max(0, Math.round((ns - base) / 1e4) / 100);
  return { p50Ms: ms(h.percentile(50)), p99Ms: ms(h.percentile(99)), maxMs: ms(h.max) };
};

/**
 * Start sampling (idempotent). Synchronous SQLite work blocks the loop, so this is
 * how long writes show up: every request waits behind them.
 */
export function startEventLoopMonitor(): void {
  if (histogram) return;
  histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();
  setInterval(() => {
    if (!histogram) return;
    last = readDelay(histogram);
    histogram.reset();
  }, WINDOW_MS).unref();
}

/** The last full minute's delay, or the partial current one right after boot. */
export function eventLoopDelay(): EventLoopDelay | null {
  if (!histogram) return null;
  return last ?? readDelay(histogram);
}
