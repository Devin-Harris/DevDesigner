/** Stacking during a morph: which object is painted over which, at any progress. */

/** An object on both slides, with its place in each slide's paint order (0 = furthest back). */
export interface StackedPair {
   key: string;
   a: number;
   b: number;
}

/** An object on one slide only, with its place in that slide's paint order. */
export interface StackedSingle<T> {
   node: T;
   side: 'a' | 'b';
   at: number;
}

/** One layer of the morph, back to front: a morphing object, or an object on one slide only. */
export type StackLayer<T> = { pair: string } | { node: T };

/**
 * Everything the morph draws, back to front. Morphing objects keep the paint order of the
 * slide the transition is closest to (it switches halfway, only where the slides disagree).
 * An object on one slide only sits right above the morphing object directly beneath it on
 * its own slide, so what covered it there still covers it here.
 *
 * It goes by paint order, not zIndex: objects can share a zIndex, and tables, sequence
 * diagrams and lines aren't painted by it. Backwards is the exact mirror of forwards.
 */
export function stackMorph<T>(
   pairs: readonly StackedPair[],
   singles: ReadonlyArray<StackedSingle<T>>,
   t: number,
   reversed: boolean
): Array<StackLayer<T>> {
   const above = new Map<string | null, Array<StackedSingle<T>>>();
   for (const s of singles) {
      let under: StackedPair | null = null;
      for (const p of pairs) {
         if (p[s.side] < s.at && (!under || p[s.side] > under[s.side])) under = p;
      }
      const key = under?.key ?? null;
      above.set(key, [...(above.get(key) ?? []), s]);
   }
   // Between the same two morphing objects, the later slide's own objects go on top.
   const later = reversed ? 'a' : 'b';
   const rank = (s: StackedSingle<T>): number => (s.side === later ? 1 : 0);
   const layersAbove = (key: string | null): Array<StackLayer<T>> =>
      (above.get(key) ?? []).sort((x, y) => rank(x) - rank(y) || x.at - y.at).map((s) => ({ node: s.node }));

   const near = t < 0.5 ? 'a' : 'b';
   const ordered = [...pairs].sort((x, y) => x[near] - y[near]);
   return [...layersAbove(null), ...ordered.flatMap((p) => [{ pair: p.key }, ...layersAbove(p.key)])];
}
