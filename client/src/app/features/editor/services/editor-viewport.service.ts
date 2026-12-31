import {
   DestroyRef,
   type ElementRef,
   computed,
   effect,
   inject,
   signal,
   untracked,
   Injectable,
   type Signal,
} from '@angular/core';
import { presentationOf, type CanvasElementModel, type SequenceDiagramModel } from '@devdesigner/shared';
import { clampSlidePan, inBlock, slideZoomFloor, type SlideView, toInner } from '../helpers/slide-zoom.helper';
import { notifySignal } from '../../../shared/helpers/signals';
import { ProjectStore } from '../state/project/project.store';
import { FrameScrollService } from './frame-scroll.service';
import { MAX_ZOOM, MIN_ZOOM } from '../shared/constants/canvas.constants';
import { elementBox, tableBox } from '../helpers/element-geometry.helper';
import type { Box, Point, Rect } from '../models/geometry.model';
/** Up to this width the bars are laid out for a phone (the 640px media queries). */
const PHONE_WIDTH = 640;
/** How long the view has to hold still before the canvas is drawn sharp again. */
const SETTLE_MS = 160;

/** How far the wheel turned, in px. Shift turns a vertical wheel sideways (mice without a horizontal one). */
function wheelDelta(event: WheelEvent): { dx: number; dy: number } {
   const unit = event.deltaMode === 1 ? 16 : 1;
   const sideways = event.shiftKey && !event.deltaX;
   return { dx: (sideways ? event.deltaY : event.deltaX) * unit, dy: sideways ? 0 : event.deltaY * unit };
}

/** What the viewport reads from the rest of the editor; the editor entry wires it with `connect`. */
export interface ViewportHost {
   readonly canvasRef: Signal<ElementRef<HTMLElement>>;
   /** Focus mode locks the view to its deck. */
   readonly focusedDeck: Signal<string | null>;
   readonly focusScreen: Signal<string>;
   readonly presentation: Signal<unknown>;
   /** Slides drawn zoomed inside their blocks (screen points over them map into the slide). */
   readonly slideViews: Signal<SlideView[]>;
   /** World footprint of everything on the canvas (zoom to fit). */
   readonly minimapItems: Signal<readonly Box[]>;
   drawnBox(id: string, box: Box): Box;
   diagramBox(d: SequenceDiagramModel): Rect | null;
}

/**
 * The canvas viewport: screen <-> world mapping, wheel zoom, zoom buttons, fit/selection zoom,
 * the home view and animated view changes.
 */
@Injectable()
export class EditorViewportService {
   private readonly store = inject(ProjectStore);
   private readonly frameScroll = inject(FrameScrollService);
   private readonly destroyRef = inject(DestroyRef);
   private host!: ViewportHost;

   connect(host: ViewportHost): void {
      this.host = host;
   }

   /** The canvas element (the viewport's screen area). */
   canvasRef(): ElementRef<HTMLElement> {
      return this.host.canvasRef();
   }

   readonly worldTransform$ = computed(() => {
      const v = this.store.viewport();
      return `translate(${v.x}px, ${v.y}px) scale(${v.zoom})`;
   });

   /**
    * The view is being panned or zoomed. Meanwhile the canvas is one layer the graphics card
    * moves and scales, instead of a page the browser paints again for every frame; it is drawn
    * sharp at its new scale as soon as the movement stops.
    */
   readonly moving$ = signal(false);
   private readonly watchMovement = effect((onCleanup) => {
      const now = this.store.viewport();
      const was = this.lastViewport;
      this.lastViewport = now;
      if (!was || was === now) return;
      untracked(() => this.moving$.set(true));
      const timer = setTimeout(() => this.moving$.set(false), SETTLE_MS);
      onCleanup(() => clearTimeout(timer));
   });
   private lastViewport: { x: number; y: number; zoom: number } | null = null;

   readonly zoomLabel$ = computed(() => `${Math.round(this.store.viewport().zoom * 100)}%`);

   /** Bumped when the canvas may have moved or resized on screen (resize, scroll). */
   private readonly canvasLayout$ = notifySignal();
   /** The canvas's screen rect, read once per layout change instead of per pointer move. */
   private readonly canvasRect$ = computed(() => {
      this.canvasLayout$();
      return this.host.canvasRef().nativeElement.getBoundingClientRect();
   });

   canvasRect(): DOMRect {
      return this.canvasRect$();
   }

   /** Watch the canvas element's size and position; returns the teardown. */
   observeCanvas(el: HTMLElement): () => void {
      const update = (): void => {
         this.canvasSize.set({ width: el.clientWidth, height: el.clientHeight });
         this.canvasLayout$.notify();
      };
      update();
      const ro = new ResizeObserver(update);
      ro.observe(el);
      const moved = (): void => this.canvasLayout$.notify();
      window.addEventListener('resize', moved);
      window.addEventListener('scroll', moved, { capture: true, passive: true });
      return () => {
         ro.disconnect();
         window.removeEventListener('resize', moved);
         window.removeEventListener('scroll', moved, { capture: true });
      };
   }

   /**
    * Screen -> world. Over a zoomed-out slide this is the slide's own coordinates (what
    * is drawn under the pointer there), so drawing, dropping and picking work inside it.
    */
   toWorld(clientX: number, clientY: number): { x: number; y: number } {
      const p = this.toWorldRaw(clientX, clientY);
      const view = this.host.slideViews().find((v) => inBlock(v, p));
      this.store.setPointerSlide(view?.frameId ?? null);
      return view ? toInner(view, p) : p;
   }

   /** Screen -> canvas world, ignoring slide zoom. */
   toWorldRaw(clientX: number, clientY: number): { x: number; y: number } {
      const rect = this.canvasRect();
      const v = this.store.viewport();
      return { x: (clientX - rect.left - v.x) / v.zoom, y: (clientY - rect.top - v.y) / v.zoom };
   }

   /** Public screen→world mapping for the sequence layer's drag-connect. */
   readonly toWorldPoint = (clientX: number, clientY: number): { x: number; y: number } =>
      this.toWorld(clientX, clientY);

   screenPoint(clientX: number, clientY: number): { x: number; y: number } {
      const rect = this.canvasRect();
      return { x: clientX - rect.left, y: clientY - rect.top };
   }

   /** Pointer over the canvas: a hovered scrollable frame shows its scrollbars. */
   onHoverMove(event: PointerEvent | null): void {
      if (!event || !this.frameScroll.extents$().size) {
         this.frameScroll.hover(null);
         return;
      }
      const rect = this.canvasRect();
      const v = this.store.viewport();
      const p = { x: (event.clientX - rect.left - v.x) / v.zoom, y: (event.clientY - rect.top - v.y) / v.zoom };
      const view = this.host.slideViews().find((sv) => inBlock(sv, p));
      this.frameScroll.hover(view ? toInner(view, p) : p);
   }

   onWheel(event: WheelEvent): void {
      event.preventDefault();
      const locked = this.host.focusedDeck();
      const slide = this.focusedSlide();
      const under = this.shownSlideUnder(this.toWorldRaw(event.clientX, event.clientY));
      // Over a scrollable frame whose content overflows, a plain wheel scrolls the frame
      // (in focus mode only one on the slide: the rest of the canvas is out of sight).
      if (!event.ctrlKey && !event.altKey && (!locked || (slide && under === slide))) {
         const at = this.toWorld(event.clientX, event.clientY);
         const frameId = this.frameScroll.frameAt(at);
         if (frameId) {
            const zoom = this.store.viewport().zoom;
            const { dx, dy } = wheelDelta(event);
            this.frameScroll.scrollBy(frameId, dx / zoom, dy / zoom);
            this.frameScroll.hover(at);
            return;
         }
      }
      // Focus mode locks the canvas, so the wheel moves around the slide, wherever the pointer is.
      if (locked) {
         if (slide) this.wheelSlide(slide, event);
         return;
      }
      // Ctrl + scroll over a shown slide zooms that slide inside its block (the block keeps its
      // size), Alt + scroll pans it, to reach items staged off the slide. "Back to slide" undoes both.
      if ((event.ctrlKey || event.altKey) && under && !this.host.presentation()) {
         this.wheelSlide(under, event);
         return;
      }
      const rect = this.canvasRect();
      // Trackpads: two-finger scroll pans, pinch (ctrlKey wheel) zooms smoothly by its delta.
      // Mouse wheels keep zooming in 10% notches.
      if (!event.ctrlKey && !event.altKey && this.isTrackpadScroll(event)) {
         const v = this.store.viewport();
         const { dx, dy } = wheelDelta(event);
         this.store.setViewport(v.x - dx, v.y - dy, v.zoom);
         return;
      }
      const factor =
         event.ctrlKey && event.deltaMode === 0
            ? Math.exp(-Math.max(-50, Math.min(50, event.deltaY)) * 0.01)
            : event.deltaY < 0
              ? 1.1
              : 1 / 1.1;
      this.applyZoom(factor, event.clientX - rect.left, event.clientY - rect.top);
   }

   /** The slide being edited in focus mode, where it is what zooming and panning act on. */
   focusedSlide(): CanvasElementModel | undefined {
      const name = this.host.focusedDeck();
      // The transition screen and a running presentation cover the slide.
      if (!name || this.host.focusScreen() === 'morph' || this.host.presentation()) return undefined;
      const shown = this.store.shownByPresentation().get(name);
      return this.store.slideFrames().find((f) => f.id === shown);
   }

   /** The wheel over a slide: Ctrl or a mouse wheel zooms it inside its block, Alt, Shift or a trackpad pans it. */
   private wheelSlide(frame: CanvasElementModel, event: WheelEvent): void {
      const { dx, dy } = wheelDelta(event);
      if (!event.ctrlKey && (event.altKey || event.shiftKey || this.isTrackpadScroll(event))) {
         const scale = this.slideScale(frame);
         this.panSlideBy(frame, dx / scale, dy / scale);
         return;
      }
      // Pinch / precision touchpads send small deltas: follow them smoothly.
      this.zoomSlideBy(frame, Math.exp(-Math.max(-50, Math.min(50, dy)) * 0.004));
   }

   /** Screen px per unit of a slide's own coordinates. */
   private slideScale(frame: CanvasElementModel): number {
      return this.store.viewport().zoom * (this.store.slideZoom()[presentationOf(frame)] ?? 1);
   }

   /** Zoom a shown slide inside its block (which keeps its size), revealing the staging room around it. */
   private zoomSlideBy(frame: CanvasElementModel, factor: number): void {
      const name = presentationOf(frame);
      this.store.setSlideZoom(name, (this.store.slideZoom()[name] ?? 1) * factor, this.zoomFloor(frame));
   }

   /** Move what a slide's block shows along with a drag on screen. */
   dragSlide(frame: CanvasElementModel, dx: number, dy: number): void {
      const scale = this.slideScale(frame);
      // The content moves with the pointer, so the view's focus moves the other way.
      this.panSlideBy(frame, -dx / scale, -dy / scale);
   }

   /** Until this time, wheel events belong to an ongoing trackpad scroll. */
   private trackpadUntil = 0;

   /**
    * Trackpad two-finger scroll vs. mouse wheel. Trackpads send pixel deltas, often
    * fractional or with a horizontal part; mouse notches are line-mode or large whole steps.
    * Once a gesture looks like a trackpad, the rest of it (until a short pause) is too.
    */
   private isTrackpadScroll(event: WheelEvent): boolean {
      const now = performance.now();
      if (event.deltaMode !== 0) return false;
      const looksPad = event.deltaX !== 0 || !Number.isInteger(event.deltaY) || Math.abs(event.deltaY) < 40;
      if (looksPad || now < this.trackpadUntil) {
         this.trackpadUntil = now + 200;
         return true;
      }
      return false;
   }

   /** The shown slide whose block covers canvas point `p`. */
   shownSlideUnder(p: { x: number; y: number }): CanvasElementModel | undefined {
      const shown = this.store.shownByPresentation();
      return this.store
         .slideFrames()
         .find(
            (f) =>
               shown.get(presentationOf(f)) === f.id &&
               p.x >= f.x &&
               p.x <= f.x + f.width &&
               p.y >= f.y &&
               p.y <= f.y + f.height
         );
   }

   /** Pan a shown slide's view by an inner offset, kept within its staging reach. */
   private panSlideBy(frame: CanvasElementModel, dx: number, dy: number): void {
      const name = presentationOf(frame);
      const scale = this.store.slideZoom()[name] ?? 1;
      const pan = this.store.slidePan()[name] ?? { x: 0, y: 0 };
      this.store.setSlidePan(
         name,
         clampSlidePan(frame, scale, { x: pan.x + dx, y: pan.y + dy }, this.zoomFloor(frame))
      );
   }

   /** How far a slide may zoom out: further when its own content reaches past the usual limit. */
   private zoomFloor(frame: CanvasElementModel): number {
      const boxes = [
         ...this.store
            .elements()
            .filter((e) => e.slideId === frame.id && e.type !== 'frame')
            .map(elementBox),
         ...this.store
            .tables()
            .filter((t) => t.slideId === frame.id)
            .map(tableBox),
      ];
      return slideZoomFloor(frame, boxes);
   }

   zoomIn(): void {
      const rect = this.canvasRect();
      this.applyZoom(1.2, rect.width / 2, rect.height / 2);
   }

   zoomOut(): void {
      const rect = this.canvasRect();
      this.applyZoom(1 / 1.2, rect.width / 2, rect.height / 2);
   }

   /** Animate back to the project's saved home view, or the default (origin, 100%). */
   resetView(): void {
      if (this.host.focusedDeck()) return;
      const home = this.store.home() ?? { x: 0, y: 0, zoom: 1 };
      this.animateViewport(home.x, home.y, home.zoom);
   }

   setHome(): void {
      if (!this.store.canEdit()) {
         return;
      }
      const v = this.store.viewport();
      void this.store.setHome({ x: v.x, y: v.y, zoom: v.zoom });
   }

   clearHome(): void {
      if (!this.store.canEdit()) {
         return;
      }
      void this.store.setHome(null);
   }

   /** Pan (keeping zoom) so the given world point is at the center of the canvas. */
   panToWorld(world: { x: number; y: number }): void {
      const rect = this.canvasRect();
      const v = this.store.viewport();
      this.store.setViewport(rect.width / 2 - world.x * v.zoom, rect.height / 2 - world.y * v.zoom, v.zoom);
   }

   /** Glide to `box` when no part near its middle is on screen; stay put when it already shows. */
   revealBox(box: Box): void {
      const rect = this.canvasRect();
      const v = this.store.viewport();
      const c = { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 };
      const at = { x: c.x * v.zoom + v.x, y: c.y * v.zoom + v.y };
      if (at.x > 0 && at.y > 0 && at.x < rect.width && at.y < rect.height) return;
      this.animateViewport(rect.width / 2 - c.x * v.zoom, rect.height / 2 - c.y * v.zoom, v.zoom);
   }

   private viewAnim = 0;

   /** Canvas pixel size, tracked so the minimap can show the visible world rectangle. */
   readonly canvasSize = signal({ width: 0, height: 0 });

   animateViewport(x: number, y: number, zoom: number): void {
      cancelAnimationFrame(this.viewAnim);
      const from = this.store.viewport();
      const projectId = this.store.projectId();
      const start = performance.now();
      const duration = 250;
      const step = (now: number): void => {
         // The store is app-wide: never write this view into another project or after teardown.
         if (this.destroyRef.destroyed || this.store.projectId() !== projectId) return;
         const t = Math.min(1, (now - start) / duration);
         const e = 1 - Math.pow(1 - t, 3);
         this.store.setViewport(
            from.x + (x - from.x) * e,
            from.y + (y - from.y) * e,
            from.zoom + (zoom - from.zoom) * e
         );
         if (t < 1) {
            this.viewAnim = requestAnimationFrame(step);
         }
      };
      this.viewAnim = requestAnimationFrame(step);
   }

   /** Animate the view so a world box fills the canvas (with a margin), at most at `maxZoom`. */
   private zoomToBox(b: Box | null, maxZoom = 2): void {
      if (this.host.focusedDeck()) return;
      if (!b || !Number.isFinite(b.x0)) return;
      const rect = this.canvasRect();
      const margin = 80;
      const w = Math.max(b.x1 - b.x0, 1);
      const h = Math.max(b.y1 - b.y0, 1);
      const zoom = Math.max(0.05, Math.min((rect.width - margin * 2) / w, (rect.height - margin * 2) / h, maxZoom));
      this.animateViewport(
         rect.width / 2 - ((b.x0 + b.x1) / 2) * zoom,
         rect.height / 2 - ((b.y0 + b.y1) / 2) * zoom,
         zoom
      );
   }

   /** The box around everything on the canvas. */
   private contentBox(): Box | null {
      let x0 = Infinity,
         y0 = Infinity,
         x1 = -Infinity,
         y1 = -Infinity;
      for (const it of this.host.minimapItems()) {
         x0 = Math.min(x0, it.x0);
         y0 = Math.min(y0, it.y0);
         x1 = Math.max(x1, it.x1);
         y1 = Math.max(y1, it.y1);
      }
      return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
   }

   /** Zoom so everything on the canvas is in view (Shift+1). */
   zoomToFit(): void {
      this.zoomToBox(this.contentBox());
   }

   /** Center all content, at most 100%, leaving room for the left tool dock. */
   fitContent(): void {
      const v = this.fittedView();
      if (v) this.animateViewport(v.x, v.y, v.zoom);
   }

   /** What a project opens on here for the first time: its home view, else 100% at the origin, or all of it. */
   showFirstView(): void {
      const rect = this.canvasRect();
      const box = this.contentBox();
      const inView = !box || (box.x0 >= 0 && box.y0 >= 0 && box.x1 <= rect.width && box.y1 <= rect.height);
      // A home view is a place on a computer's screen: a phone would show its top left corner.
      const phone = rect.width > 0 && rect.width <= PHONE_WIDTH;
      const home = phone ? null : this.store.home();
      const v = home ?? (inView || !rect.width ? null : this.fittedView()) ?? { x: 0, y: 0, zoom: 1 };
      this.store.setViewport(v.x, v.y, v.zoom);
   }

   private fittedView(): { x: number; y: number; zoom: number } | null {
      const box = this.contentBox();
      if (!box) return null;
      let { x0, x1 } = box;
      const { y0, y1 } = box;
      // Decks draw their slide list and settings panels beside the slide: leave room for them.
      if (this.store.elements().some((e) => e.type === 'frame' && e.slide)) {
         x0 -= 300;
         x1 += 300;
      }
      const rect = this.canvasRect();
      const phone = rect.width <= PHONE_WIDTH;
      const dock = phone ? 0 : 72;
      const margin = phone ? 16 : 48;
      const availW = rect.width - dock - margin * 2;
      const availH = rect.height - margin * 2 - 56; // bottom view bar
      const zoom = Math.max(MIN_ZOOM, Math.min(availW / Math.max(x1 - x0, 1), availH / Math.max(y1 - y0, 1), 1));
      return {
         x: dock + margin + availW / 2 - ((x0 + x1) / 2) * zoom,
         y: margin + availH / 2 - ((y0 + y1) / 2) * zoom,
         zoom,
      };
   }

   /** Zoom so the selection fills the view (Shift+2). */
   zoomToSelection(): void {
      this.zoomToBox(this.selectionBox());
   }

   /** Zoom to the selection unless all of it is in view already. */
   revealSelection(): void {
      const box = this.selectionBox();
      const seen = this.minimapView$();
      if (box && (box.x0 < seen.x0 || box.y0 < seen.y0 || box.x1 > seen.x1 || box.y1 > seen.y1)) {
         this.zoomToBox(box, Math.min(1, this.store.viewport().zoom));
      }
   }

   private selectionBox(): Box | null {
      const selected = new Set([
         ...this.store.selectedTableIds(),
         ...this.store.selectedElementIds(),
         ...this.store.selectedDiagramIds(),
      ]);
      if (!selected.size) return null;
      let x0 = Infinity,
         y0 = Infinity,
         x1 = -Infinity,
         y1 = -Infinity;
      const grow = (b: Box): void => {
         x0 = Math.min(x0, b.x0);
         y0 = Math.min(y0, b.y0);
         x1 = Math.max(x1, b.x1);
         y1 = Math.max(y1, b.y1);
      };
      for (const t of this.store.tables()) if (selected.has(t.id)) grow(tableBox(t));
      for (const e of this.store.elements()) if (selected.has(e.id)) grow(this.host.drawnBox(e.id, elementBox(e)));
      for (const d of this.store.sequenceDiagrams()) {
         const b = selected.has(d.id) ? this.host.diagramBox(d) : null;
         if (b) grow({ x0: b.minX, y0: b.minY, x1: b.maxX, y1: b.maxY });
      }
      return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
   }

   private applyZoom(factor: number, centerX: number, centerY: number): void {
      const center = { x: centerX, y: centerY };
      this.moveView(center, center, factor);
   }

   /** Bring what is at `from` (on the canvas's screen area) to `to`, at `factor` times the zoom. */
   moveView(from: Point, to: Point, factor: number): void {
      if (this.host.focusedDeck()) {
         const slide = this.focusedSlide();
         if (!slide) return;
         this.zoomSlideBy(slide, factor);
         this.dragSlide(slide, to.x - from.x, to.y - from.y);
         return;
      }
      const v = this.store.viewport();
      const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * factor));
      const scale = zoom / v.zoom;
      this.store.setViewport(to.x - (from.x - v.x) * scale, to.y - (from.y - v.y) * scale, zoom);
   }

   /** The visible canvas area in world coordinates (re-evaluated as the viewport changes). */
   readonly minimapView$ = computed(() => {
      const v = this.store.viewport();
      const rect = this.canvasSize();
      return {
         x0: -v.x / v.zoom,
         y0: -v.y / v.zoom,
         x1: (rect.width - v.x) / v.zoom,
         y1: (rect.height - v.y) / v.zoom,
      };
   });
}
