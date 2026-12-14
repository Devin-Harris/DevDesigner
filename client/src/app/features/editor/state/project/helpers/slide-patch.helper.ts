import type { SlideConfig, UpdateElementDto } from '@devdesigner/shared';

type SlidePatch = NonNullable<UpdateElementDto['slidePatch']>;

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * The keys of a slide config that `next` changes from `before` (a removed key maps to
 * null), so a frame update sends only those (perf round 2, RP5.3 / PN-9): a reorder or a
 * theme stamp used to send every frame's whole config, and two editors changing
 * different keys of one slide undid each other.
 */
export function slideDiff(before: SlideConfig, next: SlideConfig): SlidePatch {
   const out: Record<string, unknown> = {};
   const b = before as unknown as Record<string, unknown>;
   const n = next as unknown as Record<string, unknown>;
   for (const key of new Set([...Object.keys(b), ...Object.keys(n)])) {
      const value = n[key];
      if (value === undefined) {
         if (b[key] !== undefined) out[key] = null;
      } else if (!same(b[key], value)) {
         out[key] = value;
      }
   }
   return out as SlidePatch;
}

/** An element patch as sent: a full `slide` becomes a `slidePatch` against `before`. */
export function withSlidePatch(patch: UpdateElementDto, before: SlideConfig | undefined): UpdateElementDto {
   if (!before || !patch.slide) return patch;
   const { slide, ...rest } = patch;
   const diff = slideDiff(before, slide);
   return Object.keys(diff).length ? { ...rest, slidePatch: diff } : rest;
}

/** `slide` with `patch` applied (null removes a key), as the server merges it. */
export function applySlidePatch(slide: SlideConfig, patch: SlidePatch): SlideConfig {
   const out = { ...slide } as unknown as Record<string, unknown>;
   for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete out[key];
      else out[key] = value;
   }
   return out as unknown as SlideConfig;
}

/**
 * Two staged patches of one element row, merged: later keys win, slide patches merge key
 * by key, and a full `slide` replaces any slide patch staged before it.
 */
export function mergeElementPatches(prev: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
   const out = { ...prev, ...next };
   const prevPatch = prev['slidePatch'] as SlidePatch | undefined;
   const nextPatch = next['slidePatch'] as SlidePatch | undefined;
   if (next['slide'] !== undefined) {
      delete out['slidePatch'];
   } else if (nextPatch && prev['slide']) {
      out['slide'] = applySlidePatch(prev['slide'] as SlideConfig, nextPatch);
      delete out['slidePatch'];
   } else if (nextPatch && prevPatch) {
      out['slidePatch'] = { ...prevPatch, ...nextPatch };
   }
   return out;
}
