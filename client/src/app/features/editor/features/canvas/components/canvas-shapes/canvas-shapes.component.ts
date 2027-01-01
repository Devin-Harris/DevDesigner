import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, output } from '@angular/core';
import type { CanvasElementModel } from '@devdesigner/shared';
import { CanvasViewService } from '../../../../services/canvas-view.service';
import { EditorViewportService } from '../../../../services/editor-viewport.service';
import { FrameScrollService } from '../../../../services/frame-scroll.service';
import { CornerRadiusService, type CornerIndex } from '../../../../services/corner-radius.service';
import { CanvasContent } from '../../services/canvas-content.service';
import { CodeActionsService } from '../../../../services/code-actions.service';
import type { ShapeView } from '../../../../models/shape-view.model';
import { CODE_FONT_SIZE, codeLineMark } from '../../../../helpers/render';
import { sameItems } from '../../../../../../shared/helpers/equality';
import { HasPipe } from '../../../../../../shared/ui/pipes/collection.pipes';
import { ShapeChunkComponent } from './shape-chunk.component';
import { ShapeLayer, type ResizeHandle } from './shape-layer';

export type { ResizeHandle } from './shape-layer';

export interface ShapePointerEvent {
   id: string;
   event: PointerEvent;
}
export interface ResizeDownEvent {
   id: string;
   handle: ResizeHandle;
   event: PointerEvent;
}
export interface ShapeBendEvent {
   id: string;
   event: PointerEvent;
   /** Elbow lines: which route segment was grabbed. */
   segment?: number;
}
export interface ShapeEndpointEvent {
   id: string;
   which: 'start' | 'end';
   event: PointerEvent;
}

/** Neighbouring elements of a layer, drawn in one `<svg>`. */
interface ShapeChunk {
   key: number;
   shapes: readonly ShapeView[];
}

/**
 * SVG layer that draws the free-form canvas elements (shapes, lines/arrows,
 * freehand strokes, text) and, for the selected element, its selection outline
 * plus resize/rotate handles (shapes) or endpoint handles (lines/arrows). Purely
 * presentational: it emits intent and the editor mutates the store, mirroring the
 * connectors layer. Offset by svgOffset so negative coordinates are drawable.
 */
@Component({
   selector: 'dd-canvas-shapes',
   changeDetection: ChangeDetectionStrategy.OnPush,
   // Stacking inside the world: content slices + sequence diagrams interleave in
   // 10..299 (set by the editor), table nodes are 400, diagrams brought above every
   // element 401+, and lines/arrows clear them all.
   host: {
      '[style.z-index]': "layer$() === 'lines' ? 1000 : layer$() === 'content' ? (hostZ$() ?? 10) : null",
   },
   imports: [HasPipe, ShapeChunkComponent],
   providers: [{ provide: ShapeLayer, useExisting: CanvasShapesComponent }],
   templateUrl: './canvas-shapes.component.html',
   styleUrl: './canvas-shapes.component.scss',
})
export class CanvasShapesComponent implements ShapeLayer {
   readonly shapes = input.required<ShapeView[]>();
   /**
    * Which elements this layer draws: frames sit below connectors, lines/arrows sit
    * above everything (tables and sequence diagrams, so they can anchor to message
    * labels), and the rest sits between.
    */
   readonly layer$ = input<'all' | 'frames' | 'content' | 'lines'>('all', { alias: 'layer' });
   /** Content layer only: this instance's z-index (slots between sequence diagrams). */
   readonly hostZ$ = input<number | null>(null, { alias: 'hostZ' });
   /** Content layer only: which elements this instance draws (a slice between diagrams). */
   readonly accept = input<((id: string) => boolean) | null>(null);
   // The same views in the same order count as no change: a drag rebuilds the list on every
   // frame, and the layers that do not hold the dragged item have nothing to redraw.
   readonly visible$ = computed(
      () => {
         const layer = this.layer$();
         const all = this.shapes();
         if (layer === 'all') {
            return all;
         }
         const kind = (s: ShapeView): 'frames' | 'lines' | 'content' =>
            s.type === 'frame' ? 'frames' : s.type === 'line' || s.type === 'arrow' ? 'lines' : 'content';
         const inLayer = all.filter((s) => kind(s) === layer);
         const accept = this.accept();
         return accept ? inLayer.filter((s) => accept(s.id)) : inLayer;
      },
      { equal: sameItems }
   );
   /** `visible$` in runs drawn (and repainted) separately; an unchanged run keeps its array. */
   protected readonly chunks$ = computed<readonly ShapeChunk[]>(() => {
      const chunkOf = this.canvasView.shapeChunks$();
      const last = new Map(this.lastChunks.map((c) => [c.key, c] as const));
      const byKey = new Map<number, ShapeView[]>();
      for (const s of this.visible$()) {
         // Anything unknown (the in-progress draft) is newest, so it goes in the top run.
         const key = chunkOf.get(s.id) ?? Infinity;
         const list = byKey.get(key);
         if (list) list.push(s);
         else byKey.set(key, [s]);
      }
      this.lastChunks = [...byKey]
         .sort(([a], [b]) => a - b)
         .map(([key, shapes]) => {
            const was = last.get(key);
            return was && sameItems(was.shapes, shapes) ? was : { key, shapes };
         });
      return this.lastChunks;
   });
   private lastChunks: readonly ShapeChunk[] = [];

   readonly svgOffset$ = input.required<number>({ alias: 'svgOffset' });
   readonly dragging$ = input<boolean>(false, { alias: 'dragging' });
   readonly interactive$ = input<boolean>(true, { alias: 'interactive' });
   readonly passive$ = computed(() => this.dragging$() || !this.interactive$());
   /** Id of the text element being edited inline, so its SVG text + selection box are hidden (the textarea owns it). */
   readonly editingId$ = input<string | null>(null, { alias: 'editingId' });

   /** World-space bounding box of a shape/table being hovered as a binding target. */
   readonly bindHighlight$ = input<readonly { x: number; y: number; width: number; height: number }[]>([], { alias: 'bindHighlight' });

   private readonly canvasView = inject(CanvasViewService);
   private readonly codeActions = inject(CodeActionsService);
   private readonly content = inject(CanvasContent);
   private readonly frameScroll = inject(FrameScrollService);
   private readonly corners = inject(CornerRadiusService);
   private readonly hostRef = inject<ElementRef<HTMLElement>>(ElementRef);
   private readonly viewport = inject(EditorViewportService, { optional: true });
   protected readonly scrollBars$ = this.frameScroll.bars$;
   protected readonly paddingHandles$ = computed(() => {
      const h = this.frameScroll.paddingHandles$();
      if (!h || !this.interactive$()) return null;
      const layer = this.layer$();
      // Drawn above the frame's content by the top layer of whichever view holds the frame
      // (the canvas, or a shown slide's block).
      if (layer !== 'lines' && layer !== 'all') return null;
      return this.shapes().some((s) => s.id === h.id) ? h : null;
   });
   protected readonly cornerHandles$ = computed(() => {
      const h = this.corners.handles$();
      if (!h || !this.interactive$()) return null;
      const layer = this.layer$();
      if (layer !== 'lines' && layer !== 'all') return null;
      return this.shapes().some((s) => s.id === h.id) ? h : null;
   });
   protected dragCorner(corner: CornerIndex, event: PointerEvent): void {
      if (event.button !== 0) return;
      this.corners.drag(corner, event);
   }
   protected dragPadding(side: 'n' | 's' | 'e' | 'w', event: PointerEvent): void {
      if (event.button !== 0) return;
      this.frameScroll.dragPadding(side, event);
   }
   protected gripHover(on: boolean): void {
      this.frameScroll.gripHover$.set(on);
   }
   protected dragScrollThumb(axis: 'v' | 'h', event: PointerEvent): void {
      this.frameScroll.dragThumb(axis, event);
   }
   protected readonly visibleIds$ = computed(() => new Set(this.visible$().map((s) => s.id)));

   /**
    * Red squiggles under every line the last Format could not handle (each until that
    * side's code changes), drawn by the layer that draws the code block.
    */
   protected readonly formatErrorMarks$ = computed(() => {
      if (!this.interactive$()) return [];
      const shown = new Set(this.visible$().map((s) => s.id));
      const out: { d: string; width: number }[] = [];
      for (const err of this.codeActions.formatErrors()) {
         if (!shown.has(err.id)) continue;
         const el = this.content.elements().find((e) => e.id === err.id);
         if (el?.type !== 'code') continue;
         const source = err.side === 'modified' ? el.diffText : el.text;
         if ((source ?? '') !== err.source) continue;
         const squiggle = this.squiggle(el, err.side, err.line, err.column);
         if (squiggle) out.push(squiggle);
      }
      return out;
   });

   private squiggle(
      el: CanvasElementModel,
      side: 'original' | 'modified',
      line: number,
      column: number | undefined
   ): { d: string; width: number } | null {
      const mark = codeLineMark(el, side, line, column);
      if (!mark) return null;
      const fontSize = el.fontSize ?? CODE_FONT_SIZE;
      const y = mark.y + fontSize * 0.3;
      const step = Math.max(2, fontSize * 0.22);
      let d = `M${mark.x},${y}`;
      for (let x = mark.x, up = true; x < mark.x + mark.width; x += step, up = !up) {
         d += ` L${Math.min(x + step, mark.x + mark.width)},${y + (up ? -step / 2 : step / 2)}`;
      }
      return { d, width: Math.max(1, fontSize / 12) };
   }

   readonly elementPointerDown = output<ShapePointerEvent>();
   readonly resizeDown = output<ResizeDownEvent>();
   readonly rotateDown = output<ShapePointerEvent>();
   readonly endpointDown = output<ShapeEndpointEvent>();
   readonly bendDown = output<ShapeBendEvent>();
   readonly bendReset = output<string>();

   onBody(id: string, event: PointerEvent): void {
      if (event.button !== 0) {
         return;
      }
      // Outside the frame clipping it the item is not drawn, so it is not there to grab:
      // let the press fall through to the canvas (or whatever lies beneath).
      if (this.outsideClip(id, event)) return;
      event.stopPropagation();
      this.frameScroll.pin();
      this.elementPointerDown.emit({ id, event });
   }

   /** The pointer lies outside the clip of the frame holding this item. */
   private outsideClip(id: string, event: PointerEvent): boolean {
      const view = this.visible$().find((s) => s.id === id);
      if (!view?.frameClip) return false;
      // The editor's own screen -> world mapping (follows zoom, pan and zoomed slides).
      if (this.viewport) {
         return this.frameScroll.clippedAt(id, this.viewport.toWorld(event.clientX, event.clientY));
      }
      const svg = this.hostRef.nativeElement.querySelector<SVGSVGElement>(':scope > svg');
      const ctm = svg?.getScreenCTM();
      if (!ctm) return false;
      const pt = new DOMPoint(event.clientX, event.clientY).matrixTransform(ctm.inverse());
      const off = this.svgOffset$();
      return this.frameScroll.clippedAt(id, { x: pt.x - off, y: pt.y - off });
   }

   onResize(id: string, handle: ResizeHandle, event: PointerEvent): void {
      event.stopPropagation();
      event.preventDefault();
      this.frameScroll.pin();
      this.resizeDown.emit({ id, handle, event });
   }

   onRotate(id: string, event: PointerEvent): void {
      event.stopPropagation();
      event.preventDefault();
      this.rotateDown.emit({ id, event });
   }

   onBend(id: string, event: PointerEvent, segment?: number): void {
      event.stopPropagation();
      event.preventDefault();
      this.bendDown.emit({ id, event, segment });
   }

   /** Double-click an elbow handle: drop the hand-placed bends. */
   onBendReset(id: string, event: MouseEvent): void {
      event.stopPropagation();
      event.preventDefault();
      this.bendReset.emit(id);
   }

   onEndpoint(id: string, which: 'start' | 'end', event: PointerEvent): void {
      event.stopPropagation();
      event.preventDefault();
      this.endpointDown.emit({ id, which, event });
   }
}
