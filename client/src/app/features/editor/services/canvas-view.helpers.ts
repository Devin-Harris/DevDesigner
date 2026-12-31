import type { Signal } from '@angular/core';
import type { LifelineModel, SequenceDiagramModel, SequenceMessageModel, TableModel } from '@devdesigner/shared';
import type { ShapeView } from '../models/shape-view.model';
import type { Box, Point, Rect } from '../models/geometry.model';
import type { Connector } from '../models/connector.model';
import type { SlideView } from '../helpers/slide-zoom.helper';

/** Module-level pieces of canvas-view.service. */

export const dim = (v: ShapeView): ShapeView => ({ ...v, opacity: v.opacity * 0.5 });

export const lock = (v: ShapeView): ShapeView => ({ ...v, locked: true });

/** `make(v)`, made once per view object. */
export function variant(cache: WeakMap<ShapeView, ShapeView>, v: ShapeView, make: (v: ShapeView) => ShapeView): ShapeView {
   let out = cache.get(v);
   if (!out) {
      out = make(v);
      cache.set(v, out);
   }
   return out;
}

/** Above this many elements + tables the canvas draws only what is near the view (perf P2.5). */
export const CULL_THRESHOLD = 300;

/** Extra drawn area around the view, as a share of its size, so a pan rarely changes the DOM. */
const CULL_MARGIN = 0.75;

/** The margin once the wide one would hold more than `CROWDED` items (zoomed out, mostly). */
const CROWDED_MARGIN = 0.25;
const CROWDED = 200;

export const boxesOverlap = (a: Box, b: Box): boolean => a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0;

/**
 * The world area to draw around `view`. The wide margin is 6 times the view: with hundreds of
 * items in it, every pan and zoom frame paid for items nobody sees, and moving the area put
 * them all in the DOM in one frame. `count` tells how many items an area holds.
 */
export function cullArea(view: Box, count: (area: Box) => number): Box {
   const w = view.x1 - view.x0;
   const h = view.y1 - view.y0;
   const grown = (m: number): Box => ({
      x0: view.x0 - w * m,
      y0: view.y0 - h * m,
      x1: view.x1 + w * m,
      y1: view.y1 + h * m,
   });
   const wide = grown(CULL_MARGIN);
   return count(wide) > CROWDED ? grown(CROWDED_MARGIN) : wide;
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
