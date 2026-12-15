import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, computed, effect, inject, untracked, viewChild } from '@angular/core';
import { EditorViewportService } from '../../../../services/editor-viewport.service';
import { OverviewService } from '../../services/overview.service';

/**
 * The canvas overview's picture: one canvas over the view, under every DOM layer, painted
 * from the overview's tiles. It sits inside the world (so it pans and zooms with the DOM in
 * the same frame) and never takes the pointer: presses go to the DOM, which the overview
 * fills in under the pointer first (OverviewService).
 */
@Component({
   selector: 'dd-overview-layer',
   templateUrl: './overview-layer.component.html',
   styleUrl: './overview-layer.component.scss',
   changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OverviewLayerComponent {
   private readonly overview = inject(OverviewService);
   private readonly viewport = inject(EditorViewportService);
   private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');

   protected readonly active$ = this.overview.active;

   /** Where the canvas sits in the world: exactly over the view. */
   protected readonly box$ = computed(() => {
      const v = this.overview.view();
      return { x: v.x0, y: v.y0, width: v.x1 - v.x0, height: v.y1 - v.y0 };
   });

   constructor() {
      effect(() => {
         const active = this.overview.active();
         const view = this.overview.view();
         const dom = this.overview.dom();
         const size = this.viewport.canvasSize();
         const dpr = this.overview.dpr();
         this.overview.tilesVersion();
         untracked(() => {
            const el = this.canvas().nativeElement;
            const w = Math.max(1, Math.round(size.width * dpr));
            const h = Math.max(1, Math.round(size.height * dpr));
            if (!active) {
               if (el.width !== 1) el.width = el.height = 1;
               return;
            }
            if (el.width !== w || el.height !== h) {
               el.width = w;
               el.height = h;
            }
            const ctx = el.getContext('2d');
            if (!ctx) return;
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, w, h);
            // World coordinates from here on.
            const s = w / Math.max(1e-9, view.x1 - view.x0);
            ctx.setTransform(s, 0, 0, s, -view.x0 * s, -view.y0 * s);
            this.overview.paint(ctx, view, dom);
         });
      });

      // The pointer: hover promotes the item under it, a press that beats the hover is re-sent.
      const destroyRef = inject(DestroyRef);
      afterNextRender(() => {
         const host = this.viewport.canvasRef().nativeElement;
         const world = host.querySelector<HTMLElement>('.world') ?? host;
         const move = (e: PointerEvent): void => this.overview.onHover(e);
         const leave = (): void => this.overview.onHover(null);
         const down = (e: PointerEvent): void => this.overview.onPressCapture(e, world);
         const up = (): void => this.overview.onRelease();
         const resize = (): void => this.overview.dpr.set(globalThis.devicePixelRatio || 1);
         host.addEventListener('pointermove', move, { passive: true });
         host.addEventListener('pointerleave', leave);
         host.addEventListener('pointerdown', down, { capture: true });
         window.addEventListener('pointerup', up);
         window.addEventListener('pointercancel', up);
         window.addEventListener('resize', resize);
         destroyRef.onDestroy(() => {
            host.removeEventListener('pointermove', move);
            host.removeEventListener('pointerleave', leave);
            host.removeEventListener('pointerdown', down, { capture: true });
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            window.removeEventListener('resize', resize);
         });
      });
   }
}
