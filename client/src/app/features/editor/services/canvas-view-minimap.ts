import { computed } from '@angular/core';
import type { CanvasElementModel } from '@devdesigner/shared';
import { absolutePoints, elementBox } from '../helpers/element-geometry.helper';
import { tableHeight, tableWidth } from '../helpers/node-metrics.helper';
import { type SlideView, boxToOuter, toOuter } from '../helpers/slide-zoom.helper';
import type { MinimapItem } from '../models/minimap-item.model';
import type { CanvasViewService } from './canvas-view.service';

/** What the minimap shows of the canvas view. */
export class CanvasViewMinimap {
   constructor(private readonly host: CanvasViewService) {}

   /** Each row's footprint, kept while the row and the slide view it is drawn through stay the same. */
   private rows = new WeakMap<object, { view: SlideView | undefined; item: MinimapItem | null }>();
   private generation = 0;

   /** Simplified world-space footprint of every element, for the minimap. */
   readonly items$ = computed<MinimapItem[]>(() => {
      const items: MinimapItem[] = [];
      const z = this.host.zoomedItems();
      // Items of a shown slide are placed as drawn (through its zoom); the ones the block
      // does not show (staged outside its view) are left out, as on the canvas.
      const place = (item: MinimapItem, view: SlideView | undefined): MinimapItem | null => {
         if (!view) return item;
         const b = boxToOuter(view, item);
         const k = view.block;
         if (b.x1 < k.x0 || b.x0 > k.x1 || b.y1 < k.y0 || b.y0 > k.y1) return null;
         return { ...item, ...b, points: item.points?.map((p) => toOuter(view, p)) };
      };
      // Kept per row: a drag changes a few rows, and this runs on each of its frames.
      const add = (row: { id: string }, view: SlideView | undefined, make: () => MinimapItem): void => {
         let hit = this.rows.get(row);
         if (!hit || hit.view !== view) this.rows.set(row, (hit = { view, item: place(make(), view) }));
         if (hit.item) items.push(hit.item);
      };
      for (const t of this.host.store.tables()) {
         add(t, z.tables.get(t.id), () => ({
            kind: 'table',
            x0: t.x,
            y0: t.y,
            x1: t.x + tableWidth(t),
            y1: t.y + tableHeight(t),
         }));
      }
      for (const d of this.host.store.sequenceDiagrams()) {
         // Its box also follows its participants and messages, so it is not kept.
         const b = this.host.diagramBox(d);
         const item =
            b && place({ kind: 'sequence', x0: b.minX, y0: b.minY, x1: b.maxX, y1: b.maxY }, z.diagrams.get(d.id));
         if (item) items.push(item);
      }
      const itemOf = (el: CanvasElementModel): MinimapItem => {
         const kind: MinimapItem['kind'] =
            el.type === 'text'
               ? 'text'
               : el.type === 'line' || el.type === 'arrow' || el.type === 'freedraw'
                 ? 'line'
                 : el.type === 'frame'
                   ? 'frame'
                   : el.type === 'code'
                     ? 'text'
                     : 'shape';
         return { kind, ...elementBox(el), points: kind === 'line' ? absolutePoints(el) : undefined };
      };
      if (this.generation !== this.host.fontMetrics.generation) {
         // Text boxes hug their glyphs, which measure differently once a web font arrives.
         this.generation = this.host.fontMetrics.generation;
         this.rows = new WeakMap();
      }
      for (const el of this.host.store.elements()) add(el, z.elements.get(el.id), () => itemOf(el));
      return items;
   });
}
