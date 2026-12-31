import { inject, Injectable } from '@angular/core';
import { ProjectStore } from '../state/project/project.store';
import type { Point } from '../models/geometry.model';
import { EditorToolService } from './editor-tool.service';
import { EditorViewportService } from './editor-viewport.service';
import { FrameScrollService } from './frame-scroll.service';

/** The drawing itself. Whatever lies over it (panels, toolbars, a running presentation) has its own touches. */
const DRAWING = '.world, .drag-shield, .smart-guides, .marquee, .laser-capture';
/** Things in the drawing that a finger uses rather than moves the view by. */
const OWN_TOUCH = 'button, a, input, textarea, select, video, audio, iframe, [contenteditable="true"]';
/** A finger that travelled less than this was a tap. */
const TAP_PX = 6;

/**
 * Fingers on the canvas: two move and zoom the view at once, wherever they land; one moves it when
 * it starts on empty canvas, or anywhere in a project that can only be looked at.
 */
@Injectable()
export class TouchGesturesService {
   private readonly store = inject(ProjectStore);
   private readonly tools = inject(EditorToolService);
   private readonly viewport = inject(EditorViewportService);
   private readonly frameScroll = inject(FrameScrollService);

   private readonly fingers = new Map<number, Point>();
   /** The fingers move the view (else a single one is dragging something, like a mouse would). */
   private movingView = false;
   /** The frame one finger scrolls, when it started over content that has more to show. */
   private scrolling: string | null = null;
   private last: { mid: Point; spread: number } | null = null;
   private travelled = 0;
   /** The touch began on empty canvas: as a tap it clears the selection. */
   private onEmpty = false;
   /** The touch selected what it began on, which was only meant when it stays a tap. */
   private selecting = false;
   private raf = 0;

   /** Follow the fingers on the canvas; `letGo` ends whatever the first one was dragging. */
   attach(canvas: HTMLElement, letGo: () => void): () => void {
      const down = (event: PointerEvent): void => this.onDown(event, canvas, letGo);
      const move = (event: PointerEvent): void => this.onMove(event);
      const up = (event: PointerEvent): void => this.onUp(event);
      canvas.addEventListener('pointerdown', down, { capture: true });
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
      return () => {
         canvas.removeEventListener('pointerdown', down, { capture: true });
         window.removeEventListener('pointermove', move);
         window.removeEventListener('pointerup', up);
         window.removeEventListener('pointercancel', up);
         cancelAnimationFrame(this.raf);
      };
   }

   /** A press on empty canvas: whether it is a finger that moves the view from here on. */
   takes(event: PointerEvent): boolean {
      if (event.pointerType !== 'touch' || !this.plainTool()) return false;
      this.onEmpty = true;
      this.begin();
      return true;
   }

   private plainTool(): boolean {
      const tool = this.tools.activeTool$();
      return tool === 'select' || tool === 'hand';
   }

   private onDown(event: PointerEvent, canvas: HTMLElement, letGo: () => void): void {
      if (event.pointerType !== 'touch') return;
      // The first finger of a new touch: whatever the last one left behind is over.
      if (event.isPrimary) {
         this.fingers.clear();
         this.movingView = false;
      }
      const target = event.target as Element;
      if (target !== canvas && !target.closest(DRAWING)) return;
      this.fingers.set(event.pointerId, this.viewport.screenPoint(event.clientX, event.clientY));
      if (this.fingers.size > 1) {
         event.stopPropagation();
         if (!this.movingView) letGo();
         this.begin();
         return;
      }
      this.onEmpty = false;
      this.selecting = false;
      if (this.store.canEdit() || !this.plainTool() || target.closest(OWN_TOUCH)) return;
      // Nothing can be dragged here, so the view moves from any item. The press goes on to the
      // item as well: a tap selects it, to copy its code or see a table's details.
      this.selecting = !this.hasSelection();
      this.begin();
   }

   private hasSelection(): boolean {
      const { selectedElementIds, selectedTableIds, selectedDiagramIds } = this.store;
      return !!(selectedElementIds().length || selectedTableIds().length || selectedDiagramIds().length);
   }

   private begin(): void {
      if (!this.movingView) this.travelled = 0;
      this.movingView = true;
      this.last = this.grip();
      const [only] = this.fingers.values();
      const rect = this.viewport.canvasRect();
      this.scrolling =
         this.fingers.size === 1
            ? this.frameScroll.frameAt(this.viewport.toWorld(only.x + rect.left, only.y + rect.top))
            : null;
   }

   private onMove(event: PointerEvent): void {
      if (!this.fingers.has(event.pointerId)) return;
      this.fingers.set(event.pointerId, this.viewport.screenPoint(event.clientX, event.clientY));
      if (this.movingView && !this.raf) this.raf = requestAnimationFrame(() => this.apply());
   }

   private apply(): void {
      this.raf = 0;
      const now = this.grip();
      const was = this.last;
      if (!this.movingView || !now || !was) return;
      this.last = now;
      const dx = now.mid.x - was.mid.x;
      const dy = now.mid.y - was.mid.y;
      this.travelled += Math.hypot(dx, dy) + Math.abs(now.spread - was.spread);
      if (this.scrolling) {
         const { zoom } = this.store.viewport();
         this.frameScroll.scrollBy(this.scrolling, -dx / zoom, -dy / zoom);
         return;
      }
      this.viewport.moveView(was.mid, now.mid, was.spread && now.spread ? now.spread / was.spread : 1);
   }

   private onUp(event: PointerEvent): void {
      if (!this.fingers.has(event.pointerId)) return;
      if (this.raf) {
         cancelAnimationFrame(this.raf);
         this.apply();
      }
      this.fingers.delete(event.pointerId);
      if (!this.movingView) return;
      if (this.fingers.size) {
         // The finger that stays goes on moving the view from where it is.
         this.begin();
         return;
      }
      this.movingView = false;
      this.last = null;
      if (this.travelled < TAP_PX ? this.onEmpty : this.selecting) this.store.clearSelection();
   }

   /** The point between the fingers and how far apart they are (0 for one finger). */
   private grip(): { mid: Point; spread: number } | null {
      const [a, b] = this.fingers.values();
      if (!a) return null;
      if (!b) return { mid: a, spread: 0 };
      return { mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, spread: Math.hypot(a.x - b.x, a.y - b.y) };
   }
}
