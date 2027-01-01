import type { Signal } from '@angular/core';
import type {
   CanvasElementModel,
   LifelineModel,
   SequenceDiagramModel,
   SequenceMessageModel,
   TableModel,
} from '@devdesigner/shared';
import type { ShapeView } from '../models/shape-view.model';
import type { Box, Point, Rect } from '../models/geometry.model';
import type { Connector } from '../models/connector.model';
import type { SlideView } from '../helpers/slide-zoom.helper';
import { elementBox, tableBox } from '../helpers/element-geometry.helper';

/** Module-level pieces of canvas-view.service. */

export const dim = (v: ShapeView): ShapeView => ({ ...v, opacity: v.opacity * 0.5 });

export const lock = (v: ShapeView): ShapeView => ({ ...v, locked: true });

/** `make(v)`, made once per view object. */
export function variant(
   cache: WeakMap<ShapeView, ShapeView>,
   v: ShapeView,
   make: (v: ShapeView) => ShapeView
): ShapeView {
   let out = cache.get(v);
   if (!out) {
      out = make(v);
      cache.set(v, out);
   }
   return out;
}

/** Above this many nodes (roughly) the canvas draws only what is near the view (perf P2.5). */
export const CULL_THRESHOLD = 3000;

/**
 * With more elements and tables than this on screen, panning is faster without a layer of its own
 * for the canvas: the browser re-sorts everything in such a layer whenever anything moves.
 */
export const LAYER_LIMIT = 600;

/**
 * About how many DOM nodes an element takes to draw. Counting elements alone let a project of
 * 120 code blocks keep all of their 19,000 nodes on the page.
 */
export function drawCost(e: Pick<CanvasElementModel, 'type' | 'text' | 'diffText'>): number {
   switch (e.type) {
      case 'code':
         return 20 + ((e.text?.length ?? 0) + (e.diffText?.length ?? 0)) / 3;
      case 'grid':
         return 20 + (e.text?.length ?? 0) / 8;
      default:
         return 10;
   }
}

/** The same for a table: its header, and a dozen nodes per column. */
const tableDrawCost = (t: Pick<TableModel, 'columns'>): number => 12 + t.columns.length * 12;

/** What drawing these elements and tables takes; with an `area`, only the ones in it. */
export function totalDrawCost(
   elements: readonly CanvasElementModel[],
   tables: readonly TableModel[],
   area?: Box
): number {
   let cost = 0;
   for (const e of elements) if (!area || boxesOverlap(elementBox(e), area)) cost += drawCost(e);
   for (const t of tables) if (!area || boxesOverlap(tableBox(t), area)) cost += tableDrawCost(t);
   return cost;
}

/** Extra drawn area around the view, as a share of its size, so a pan rarely changes the DOM. */
const CULL_MARGIN = 0.75;

/** The margin once what the wide one holds costs more than `CROWDED` to draw (zoomed out, mostly). */
const CROWDED_MARGIN = 0.25;
const CROWDED = 2000;

export const boxesOverlap = (a: Box, b: Box): boolean => a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0;

/**
 * The world area to draw around `view`. The wide margin is 6 times the view: with hundreds of
 * items in it, every pan and zoom frame paid for items nobody sees, and moving the area put
 * them all in the DOM in one frame. `cost` tells what drawing an area takes (see `drawCost`).
 */
export function cullArea(view: Box, cost: (area: Box) => number): Box {
   const w = view.x1 - view.x0;
   const h = view.y1 - view.y0;
   const grown = (m: number): Box => ({
      x0: view.x0 - w * m,
      y0: view.y0 - h * m,
      x1: view.x1 + w * m,
      y1: view.y1 + h * m,
   });
   const wide = grown(CULL_MARGIN);
   return cost(wide) > CROWDED ? grown(CROWDED_MARGIN) : wide;
}

/** Prefix of an id in `shapeChunks`' input: the element takes a hundred or more nodes to draw. */
export const HEAVY_MARK = '*';

/** Elements per run, and how many of them a heavy one counts for. */
const CHUNK_SIZE = 64;
const HEAVY_WEIGHT = 8;

/** Splits elements (ids in drawing order) into runs of neighbours; id -> run number. */
export function shapeChunks(order: readonly string[]): ReadonlyMap<string, number> {
   const out = new Map<string, number>();
   let chunk = 0;
   let used = 0;
   for (const entry of order) {
      const heavy = entry.startsWith(HEAVY_MARK);
      if (used >= CHUNK_SIZE) {
         chunk += 1;
         used = 0;
      }
      used += heavy ? HEAVY_WEIGHT : 1;
      out.set(heavy ? entry.slice(HEAVY_MARK.length) : entry, chunk);
   }
   return out;
}

/** A relationship end being re-pointed, drawn to the cursor before it is released. */
export interface RelinkPreview {
   relationshipId: string;
   which: 'source' | 'target';
   cursor: Point;
}

/** What a slide's block draws. */
export interface SlideLayerParts {
   shapes: ShapeView[];
   tables: TableModel[];
   connectors: Connector[];
   hiddenDiagrams: string[];
}

/** One shown slide's own set of canvas layers, placed at its block. */
export interface SlideLayer extends Omit<SlideLayerParts, 'hiddenDiagrams'> {
   view: SlideView;
   transform: string;
   left: number;
   top: number;
   width: number;
   height: number;
   hiddenDiagramIds: ReadonlySet<string>;
   toWorld: (clientX: number, clientY: number) => Point;
}

/** What the canvas view reads from sub-features; the editor entry wires it with `connect`. */
export interface CanvasViewHost {
   /** The text element being edited inline (drawn by the editor overlay, not the layer). */
   readonly editingTextId: Signal<string | null>;
   readonly relinkPreview: Signal<RelinkPreview | null>;
}

/** A sequence diagram's bounding box as drawn (header, spines and padding). */
export function drawnDiagramBox(
   d: SequenceDiagramModel,
   lifelines: readonly LifelineModel[],
   messages: readonly SequenceMessageModel[]
): Rect | null {
   const pad = 26;
   const lls = lifelines.filter((l) => l.diagramId === d.id);
   if (!lls.length) return null;
   const hb = d.originY + d.headerHeight;
   const maxRow = messages
      .filter((m) => m.diagramId === d.id)
      .reduce((mx, m) => Math.max(mx, Math.round((m.y - hb) / d.rowSpacing)), 0);
   return {
      minX: Math.min(...lls.map((l) => l.x - l.width / 2)) - pad,
      maxX: Math.max(...lls.map((l) => l.x + l.width / 2)) + pad,
      minY: d.originY - pad,
      maxY: hb + d.rowSpacing * (Math.max(1, maxRow) + 1) + pad,
   };
}

/** Whether two lists hold the same elements in the same stacking (they may have moved). */
export function sameStacking(a: readonly CanvasElementModel[], b: readonly CanvasElementModel[]): boolean {
   return (
      a.length === b.length &&
      a.every((e, i) => {
         const o = b[i];
         return e === o || (e.id === o.id && e.zIndex === o.zIndex && e.aboveTables === o.aboveTables);
      })
   );
}

/**
 * How sequence diagrams stack against drawing elements: each diagram's CSS z-index, and which
 * slice of the content layer each element is drawn in. `locked` are the layout items under shown
 * slides, which sit beneath everything on them.
 */
export function stackDiagrams(
   els: readonly CanvasElementModel[],
   diagrams: readonly SequenceDiagramModel[],
   locked: ReadonlySet<string>
): { z: Map<string, number>; segmentOf: Map<string, number>; segments: number } {
   const maxZ = els.reduce((m, e) => Math.max(m, e.zIndex), -Infinity);
   const sorted = [...diagrams].sort((a, b) => a.zIndex - b.zIndex);
   const among = sorted.filter((d) => d.zIndex <= maxZ);
   const z = new Map<string, number>();
   among.forEach((d, i) => z.set(d.id, 11 + 2 * i));
   // 401 is the above-tables content slice (elements brought in front of the ERD).
   sorted.filter((d) => d.zIndex > maxZ).forEach((d, i) => z.set(d.id, 402 + i));
   const segmentOf = new Map<string, number>();
   for (const e of els) {
      if (locked.has(e.id)) {
         segmentOf.set(e.id, 0);
         continue;
      }
      if (e.aboveTables) {
         segmentOf.set(e.id, among.length + 1);
         continue;
      }
      let s = 0;
      while (s < among.length && among[s].zIndex < e.zIndex) s++;
      segmentOf.set(e.id, s);
   }
   return { z, segmentOf, segments: among.length + 1 };
}
