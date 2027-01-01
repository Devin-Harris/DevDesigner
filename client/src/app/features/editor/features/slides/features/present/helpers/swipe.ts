/** A finger has to travel this far for a swipe (px), and mostly in one direction. */
const SWIPE_PX = 48;
/** Taps this close to the bottom edge call up the control bar instead of the next slide. */
const BAR_STRIP_PX = 72;

export type TouchAction = 'next' | 'prev' | 'bar' | null;

/** Reads touches on the slide: swipe left / right to step, swipe up or tap the bottom edge for the controls. */
export class SlideTouch {
   private start: { id: number; x: number; y: number } | null = null;
   private handledAt = -Infinity;

   down(event: PointerEvent): void {
      this.start =
         event.pointerType === 'touch' && event.isPrimary
            ? { id: event.pointerId, x: event.clientX, y: event.clientY }
            : null;
   }

   up(event: PointerEvent, height: number): TouchAction {
      const s = this.start;
      this.start = null;
      if (!s || s.id !== event.pointerId) return null;
      const dx = event.clientX - s.x;
      const dy = event.clientY - s.y;
      let action: TouchAction = null;
      if (Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5) action = dx < 0 ? 'next' : 'prev';
      else if (dy <= -SWIPE_PX && -dy > Math.abs(dx) * 1.5) action = 'bar';
      else if (Math.hypot(dx, dy) < 10 && s.y > height - BAR_STRIP_PX) action = 'bar';
      if (action) this.handledAt = event.timeStamp;
      return action;
   }

   /** Whether a click is the tail end of a touch already acted on. */
   handled(event: Event): boolean {
      return event.timeStamp - this.handledAt < 400;
   }
}
