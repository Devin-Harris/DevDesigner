import { isDevMode } from '@angular/core';

/**
 * Dev-only hot-path counters for the perf harness (perf round 2, RP0.3). Off unless
 * this is a dev build AND `localStorage['dd.perfCounters'] === '1'`; when off,
 * {@link perfCount} is one boolean check. The harness reads and resets them through
 * `window.__ddPerf` (e.g. counts per frame: divide by the frames it dispatched).
 */
const enabled = ((): boolean => {
   try {
      return isDevMode() && typeof localStorage !== 'undefined' && localStorage.getItem('dd.perfCounters') === '1';
   } catch {
      return false;
   }
})();

const counts: Record<string, number> = {};

if (enabled && typeof window !== 'undefined') {
   (window as unknown as { __ddPerf: unknown }).__ddPerf = {
      counts,
      reset: (): void => {
         for (const key of Object.keys(counts)) delete counts[key];
      },
   };
}

/** Count one run of a hot path (dev builds with the flag only). */
export function perfCount(name: string): void {
   if (enabled) counts[name] = (counts[name] ?? 0) + 1;
}
