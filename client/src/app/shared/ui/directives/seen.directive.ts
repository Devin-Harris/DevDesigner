import { DestroyRef, Directive, ElementRef, afterNextRender, inject, signal } from '@angular/core';

/** How far outside the scroll area already counts, so a card is ready when it arrives. */
const MARGIN = '300px';

/**
 * `#card="ddSeen"`: `card.seen$()` turns true once the element comes (nearly) into view, and
 * stays true. For content that is expensive to load and may never be scrolled to.
 */
@Directive({ selector: '[ddSeen]', exportAs: 'ddSeen' })
export class SeenDirective {
   private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
   private readonly seen = signal(typeof IntersectionObserver === 'undefined');
   readonly seen$ = this.seen.asReadonly();

   constructor() {
      const destroy = inject(DestroyRef);
      afterNextRender(() => {
         if (this.seen()) return;
         const observer = new IntersectionObserver(
            (entries) => {
               if (!entries.some((e) => e.isIntersecting)) return;
               this.seen.set(true);
               observer.disconnect();
            },
            { rootMargin: MARGIN }
         );
         observer.observe(this.host.nativeElement);
         destroy.onDestroy(() => observer.disconnect());
      });
   }
}
