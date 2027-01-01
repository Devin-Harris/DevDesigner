import { signal, type Signal, type WritableSignal } from '@angular/core';
import type { RenderedSlide, SlideDrawing } from '../models/rendered-slide.model';

/** Runs `work` when the page has a quiet moment (or after a while anyway). */
export type WhenIdle = (work: () => void) => void;

const whenIdle: WhenIdle = (work) => {
   if (typeof requestIdleCallback === 'function') requestIdleCallback(work, { timeout: 300 });
   else setTimeout(work, 16);
};

/**
 * The slides of a running presentation. The one it starts on is drawn first, so the show opens
 * at once however long the deck is; the rest follow in the background, nearest to the slide on
 * screen first, and never while something is moving.
 */
export class SlideShow {
   private readonly slides_: WritableSignal<readonly RenderedSlide[]>;
   /** Every slide in order; the ones not drawn yet are `pending`. */
   readonly slides: Signal<readonly RenderedSlide[]>;
   private readonly drawing = new Map<number, Promise<void>>();
   private near = 0;
   private held = false;
   private stopped = false;
   private filling = false;

   constructor(
      private readonly source: SlideDrawing,
      private readonly idle: WhenIdle = whenIdle
   ) {
      this.slides_ = signal(Array.from({ length: source.size }, (_, at) => source.pending(at)));
      this.slides = this.slides_.asReadonly();
   }

   /** Slide `at` drawn: resolves at once when it already is. */
   ready(at: number): Promise<void> {
      if (!this.slides_()[at]?.pending) return Promise.resolve();
      let job = this.drawing.get(at);
      if (!job) {
         job = this.draw(at).finally(() => this.drawing.delete(at));
         this.drawing.set(at, job);
      }
      return job;
   }

   /** Draw the rest in the background, those around `at` first. Call again as the show moves on. */
   fillFrom(at: number): void {
      this.near = at;
      this.fill();
   }

   /** Leave the background work for later while `on` (a transition is playing). */
   hold(on: boolean): void {
      this.held = on;
      if (!on) this.fill();
   }

   stop(): void {
      this.stopped = true;
   }

   private async draw(at: number): Promise<void> {
      const drawn = await this.source.slide(at);
      if (this.stopped) return;
      this.slides_.update((list) => list.map((s, i) => (i === at ? drawn : s)));
   }

   private fill(): void {
      if (this.filling || this.held || this.stopped || this.nextPending() < 0) return;
      this.filling = true;
      this.idle(() => {
         this.filling = false;
         if (this.held || this.stopped) return;
         const at = this.nextPending();
         if (at < 0) return;
         void this.ready(at).then(
            () => this.fill(),
            // One slide that can't be drawn must not keep the others from being ready.
            () => {
               this.slides_.update((list) => list.map((s, i) => (i === at ? { ...s, pending: false } : s)));
               this.fill();
            }
         );
      });
   }

   /** The closest slide still to draw, the ones ahead before the ones behind; -1 when all are drawn. */
   private nextPending(): number {
      const list = this.slides_();
      for (let d = 0; d < list.length; d += 1) {
         for (const at of [this.near + d, this.near - d]) if (list[at]?.pending) return at;
      }
      return -1;
   }
}
