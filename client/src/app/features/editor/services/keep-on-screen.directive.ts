import { computed, DestroyRef, Directive, ElementRef, inject, input, signal } from '@angular/core';
import { EditorViewportService } from './editor-viewport.service';
import { ToolbarPrefsService } from './toolbar-prefs.service';

/** Room left between a toolbar and the edge of the canvas (or the tool dock). */
const EDGE = 8;
/** Where the tool dock starts. */
const DOCK_LEFT = 16;

/**
 * A floating toolbar centred on what it belongs to (`ddKeepOnScreen` is that x), moved aside just
 * enough not to leave the canvas or slip under the tool dock. Once its item is out of view it
 * goes with it.
 */
@Directive({
   selector: '[ddKeepOnScreen]',
   host: { '[style.left.px]': 'left$()' },
})
export class KeepOnScreenDirective {
   readonly center$ = input.required<number>({ alias: 'ddKeepOnScreen' });

   private readonly viewport = inject(EditorViewportService);
   private readonly prefs = inject(ToolbarPrefsService);
   /** Watched rather than read, so following a pan costs no extra layout. */
   private readonly width$ = signal(0);

   protected readonly left$ = computed(() => {
      const center = this.center$();
      const half = this.width$() / 2;
      const dock = this.prefs.leftDockWidth$();
      const min = (dock ? DOCK_LEFT + dock : 0) + EDGE + half;
      const max = this.viewport.canvasSize().width - EDGE - half;
      if (!half || max < min) return center;
      const kept = Math.min(max, Math.max(min, center));
      // Far enough past the edge that the item is gone: slide out after it, without a jump.
      const past = Math.max(0, Math.abs(center - kept) - min);
      return kept + Math.sign(center - kept) * past;
   });

   constructor() {
      const el = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
      const observer = new ResizeObserver(() => this.width$.set(el.offsetWidth));
      observer.observe(el);
      inject(DestroyRef).onDestroy(() => observer.disconnect());
   }
}
