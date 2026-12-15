import type { Box } from '../../../models/geometry.model';
import { TILE_PX } from '../overview.constants';

/** One tile: `level` is log2 of its device-pixel scale in half steps; (i, j) its column and row. */
export interface TileKey {
   level: number;
   i: number;
   j: number;
}

export const tileId = (k: TileKey): string => `${k.level}:${k.i}:${k.j}`;

/** Device pixels per world unit at a level. */
export const levelScale = (level: number): number => Math.pow(2, level / 2);

/** The level drawn at `zoom`: the first whose scale is at least zoom × dpr (tiles only ever shrink, so stay sharp). */
export function levelFor(zoom: number, dpr: number): number {
   return Math.ceil(Math.log2(Math.max(1e-6, zoom * dpr)) * 2 - 1e-9);
}

/** World edge of one tile at a level. */
export const tileWorld = (level: number): number => TILE_PX / levelScale(level);

/** A tile's world rect. */
export function tileBox(k: TileKey): Box {
   const w = tileWorld(k.level);
   return { x0: k.i * w, y0: k.j * w, x1: (k.i + 1) * w, y1: (k.j + 1) * w };
}

/** Tiles of `level` covering `view`, grown by `ring` tiles each way, nearest the view's centre first. */
export function tilesCovering(view: Box, level: number, ring = 0): TileKey[] {
   const w = tileWorld(level);
   const i0 = Math.floor(view.x0 / w) - ring;
   const j0 = Math.floor(view.y0 / w) - ring;
   const i1 = Math.floor(view.x1 / w) + ring;
   const j1 = Math.floor(view.y1 / w) + ring;
   const cx = (view.x0 + view.x1) / 2 / w - 0.5;
   const cy = (view.y0 + view.y1) / 2 / w - 0.5;
   const out: TileKey[] = [];
   for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) out.push({ level, i, j });
   return out.sort((a, b) => Math.hypot(a.i - cx, a.j - cy) - Math.hypot(b.i - cx, b.j - cy));
}

export const overlaps = (a: Box, b: Box): boolean => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

/** The bucket for boxes too big to file cell by cell (every query checks it). */
const BIG = 'big';

/**
 * Items bucketed by a coarse world grid, so a tile or a pointer finds its items without
 * walking every item on the canvas.
 */
export class SpatialIndex<T extends { box: Box }> {
   private readonly cells = new Map<string, T[]>();

   constructor(
      readonly items: readonly T[],
      private readonly cell = 2048
   ) {
      for (const it of items) {
         this.eachCell(it.box, (k) => {
            const list = this.cells.get(k);
            if (list) list.push(it);
            else this.cells.set(k, [it]);
         });
      }
   }

   /** Items whose box meets `box`, each once, in index order. */
   query(box: Box): T[] {
      if (this.span(box) > 64) return this.items.filter((it) => overlaps(it.box, box));
      const seen = new Set<T>();
      const take = (k: string): void => {
         for (const it of this.cells.get(k) ?? []) if (!seen.has(it) && overlaps(it.box, box)) seen.add(it);
      };
      this.eachCell(box, take);
      take(BIG);
      if (seen.size < 2) return [...seen];
      this.order ??= new Map(this.items.map((it, n) => [it, n]));
      const order = this.order;
      return [...seen].sort((a, b) => order.get(a)! - order.get(b)!);
   }

   private order: Map<T, number> | null = null;

   private span(box: Box): number {
      const c = this.cell;
      return (Math.floor(box.x1 / c) - Math.floor(box.x0 / c) + 1) * (Math.floor(box.y1 / c) - Math.floor(box.y0 / c) + 1);
   }

   private eachCell(box: Box, f: (key: string) => void): void {
      const c = this.cell;
      const i0 = Math.floor(box.x0 / c);
      const i1 = Math.floor(box.x1 / c);
      const j0 = Math.floor(box.y0 / c);
      const j1 = Math.floor(box.y1 / c);
      // A huge box (a giant frame) would touch thousands of cells: put it in one shared bucket.
      if (this.span(box) > 64) {
         f(BIG);
         return;
      }
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) f(`${i}:${j}`);
   }
}
