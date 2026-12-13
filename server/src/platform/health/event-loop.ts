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

const read = (h: IntervalHistogram): EventLoopDelay => ({
  p50Ms: Math.round(h.percentile(50) / 1e4) / 100,
  p99Ms: Math.round(h.percentile(99) / 1e4) / 100,
  maxMs: Math.round(h.max / 1e4) / 100,
});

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
    last = read(histogram);
    histogram.reset();
  }, WINDOW_MS).unref();
}

/** The last full minute's delay, or the partial current one right after boot. */
export function eventLoopDelay(): EventLoopDelay | null {
  if (!histogram) return null;
  return last ?? read(histogram);
}
