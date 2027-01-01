import { schemaRects, unionRects, type PointModel, type SchemaModel } from '@devdesigner/shared';
import type { Box } from '../models/geometry.model';

const overlaps = (a: Box, b: Box): boolean => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

/**
 * Top-left corner for a `size` box as near to `at` (its top-left) as possible without touching any
 * of `taken`, keeping `margin` clear around it. Searches outward in rings, then falls back to the
 * right of everything.
 */
export function freeSpot(
   at: PointModel,
   size: { width: number; height: number },
   taken: readonly Box[],
   margin: { x: number; y: number }
): PointModel {
   const free = (p: PointModel): boolean => {
      const box = {
         x0: p.x - margin.x,
         y0: p.y - margin.y,
         x1: p.x + size.width + margin.x,
         y1: p.y + size.height + margin.y,
      };
      return !taken.some((t) => overlaps(box, t));
   };
   if (free(at)) return at;
   const step = { x: Math.round(size.width / 2), y: Math.round(size.height / 2) };
   for (let ring = 1; ring <= 16; ring++) {
      const found: PointModel[] = [];
      for (let i = -ring; i <= ring; i++) {
         for (let j = -ring; j <= ring; j++) {
            if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
            const p = { x: at.x + i * step.x, y: at.y + j * step.y };
            if (free(p)) found.push(p);
         }
      }
      if (found.length) {
         const far = (p: PointModel): number => Math.hypot(p.x - at.x, p.y - at.y);
         return found.reduce((best, p) => (far(p) < far(best) ? p : best));
      }
   }
   return { x: Math.round(Math.max(...taken.map((t) => t.x1)) + margin.x), y: at.y };
}

/** `at`, or the nearest place where a project file's content covers nothing of `current`. */
export function freeSpotForContent(file: unknown, current: SchemaModel | null, at: PointModel): PointModel {
   const added = (file as { schema?: Partial<SchemaModel> } | null)?.schema;
   if (!current || !Array.isArray(added?.tables) || !Array.isArray(added.elements)) return at;
   const size = unionRects(
      schemaRects({
         ...current,
         tables: added.tables,
         elements: added.elements,
         sequenceDiagrams: added.sequenceDiagrams ?? [],
         lifelines: added.lifelines ?? [],
         sequenceMessages: added.sequenceMessages ?? [],
      })
   );
   if (!size) return at;
   const taken = schemaRects(current).map((r) => ({ x0: r.x, y0: r.y, x1: r.x + r.w, y1: r.y + r.h }));
   return freeSpot(at, { width: size.w, height: size.h }, taken, { x: 40, y: 40 });
}
