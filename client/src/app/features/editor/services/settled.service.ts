import { computed, inject, Injectable, type Signal } from '@angular/core';
import { PointerGestureService } from './pointer-gesture.service';

/**
 * Work that can wait for a drag to end. Every frame of a drag writes new positions, and side
 * panels that list what is on a slide would redo their lists each time for nothing.
 */
@Injectable()
export class SettledService {
   private readonly gesture = inject(PointerGestureService);

   /** Like `computed`, but keeps its value while items are being dragged and catches up on release. */
   settled<T>(work: () => T, options?: { equal: (a: T, b: T) => boolean }): Signal<T> {
      let last: { value: T } | null = null;
      return computed(() => {
         if (last && this.gesture.movingItems()) return last.value;
         last = { value: work() };
         return last.value;
      }, options);
   }
}
