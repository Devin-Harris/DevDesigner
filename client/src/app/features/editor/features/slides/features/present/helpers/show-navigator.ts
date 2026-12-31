import { computed, signal } from '@angular/core';
import { transitionMorphs } from '@devdesigner/shared';
import { slideAtStep, type RenderedSlide } from '../../../services/slide-render.service';
import type { SlideShow } from '../../../services/slide-show';
import type { SlideUrls } from './slide-urls';
import { playSlideStep } from './step-player';
import { type TransitionRunner, transitionAnimates, transitionSetup } from './transition-runner';

/** Morph only between slides of the same size; otherwise it would have to stretch one. */
function sameSize(a: RenderedSlide, b: RenderedSlide): boolean {
   return Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1;
}

/** Which slide and build step a running show is on, and the moves between them. */
export class ShowNavigator {
   readonly index$ = signal(0);
   /** Build step shown on the current slide (0 = nothing revealed yet). */
   readonly step$ = signal(0);
   /** Counts moves, so one that had to wait for its slide gives way to a later one. */
   private turn = 0;

   constructor(
      private readonly show: () => SlideShow,
      private readonly runner: TransitionRunner,
      private readonly urls: SlideUrls
   ) {}

   private get slides(): readonly RenderedSlide[] {
      return this.show().slides();
   }

   maxStep(index: number): number {
      return this.slides[index]?.maxStep ?? 0;
   }

   /**
    * The lowest step a slide rests on: 1 when its first animation group plays by itself
    * (so stepping back never lands on the not-yet-played state), else 0.
    */
   firstStep(index: number): number {
      return this.slides[index]?.plan.groups[0]?.auto ? 1 : 0;
   }

   /** The morph a press of "next" would play, once both of its slides are drawn. */
   readonly upcoming = computed<{ from: RenderedSlide; to: RenderedSlide; step: number } | null>(
      () => {
         const i = this.index$();
         const slides = this.show().slides();
         const from = slides[i];
         const to = slides[i + 1];
         const step = this.step$();
         if (!from || !to || from.pending || to.pending || step < from.maxStep) return null;
         const morphs = transitionAnimates(to.transition) && transitionMorphs(to.transition) && sameSize(from, to);
         return morphs ? { from, to, step } : null;
      },
      { equal: (a, b) => a?.from === b?.from && a?.to === b?.to && a?.step === b?.step }
   );

   async forward(): Promise<void> {
      this.runner.cancel();
      const i = this.index$();
      if (this.step$() < this.maxStep(i)) await this.goStep(this.step$() + 1);
      else await this.go(i + 1, 0);
   }

   async backward(): Promise<void> {
      this.runner.cancel();
      const i = this.index$();
      if (this.step$() > this.firstStep(i)) await this.goStep(this.step$() - 1);
      else if (await this.arrive(i - 1)) await this.go(i - 1, this.maxStep(i - 1));
   }

   /** Cut straight to a slide, before (`start`) or after (`end`) its animations. */
   async jump(index: number, state: 'start' | 'end' = 'start'): Promise<void> {
      this.runner.cancel();
      if (!(await this.arrive(index))) return;
      await this.go(index, state === 'end' ? this.maxStep(index) : this.firstStep(index), true);
   }

   /** Go to a specific slide + step (used when following a presenter). */
   async goTo(index: number, step: number): Promise<void> {
      this.runner.cancel();
      if (index !== this.index$()) await this.go(index, step);
      else if (step !== this.step$()) await this.goStep(step);
   }

   /** Play the current slide's leading click-less animations, if it has them and they have not played. */
   async playAutomatic(): Promise<void> {
      if (this.step$() === 0 && this.firstStep(this.index$()) === 1) await this.goStep(1);
   }

   /**
    * Wait for a slide to be drawn (nearly always it already is). False when there is no such
    * slide, or when another move was asked for meanwhile.
    */
   private async arrive(index: number): Promise<boolean> {
      const turn = (this.turn += 1);
      const slide = this.slides[index];
      if (!slide) return false;
      if (slide.pending)
         await this.show()
            .ready(index)
            .catch(() => undefined);
      return turn === this.turn;
   }

   /**
    * Move within the current slide's animations. One step forward plays that group's
    * animations on the objects; one back undoes it quickly; a longer jump cross-fades.
    */
   private async goStep(target: number): Promise<void> {
      this.turn += 1;
      const from = this.step$();
      const slide = this.slides[this.index$()];
      if (!slide || target === from) return;
      await playSlideStep(
         this.runner,
         slide,
         from,
         target,
         (k) => this.urls.at(slide, k),
         () => this.step$.set(target)
      );
   }

   /**
    * Move to slide `target` showing build step `toStep`. Going forward plays the
    * target's own transition; going back plays the slide being left, reversed.
    * `instant` skips animation.
    */
   async go(target: number, toStep: number, instant = false): Promise<void> {
      if (!(await this.arrive(target))) return;
      await this.goSlide(target, toStep, instant);
      // A first animation group that needs no click plays as soon as its slide is up.
      if (toStep === 0 && this.index$() === target) await this.playAutomatic();
   }

   private async goSlide(target: number, toStep: number, instant: boolean): Promise<void> {
      const at = this.index$();
      const from = this.slides[at];
      const to = this.slides[target];
      if (!from || !to || target === at) return;
      const forward = target > at;
      const t = (forward ? to : from).transition;
      const commit = (): void => {
         this.index$.set(target);
         this.step$.set(toStep);
      };
      if (instant || Math.abs(target - at) !== 1 || !transitionAnimates(t)) {
         commit();
         return;
      }
      await this.runner.run({
         fromUrl: this.urls.at(from, this.step$()),
         toUrl: this.urls.at(to, toStep),
         duration: t.duration,
         easing: t.easing,
         setup: transitionSetup(t, forward),
         commit,
         // Objects on both slides morph whenever the transition says so; the rest of the
         // slide then moves the transition's own way (fade / slide / zoom / cut).
         morph:
            transitionMorphs(t) && sameSize(from, to)
               ? { from: slideAtStep(from, this.step$()), to: slideAtStep(to, toStep), reversed: !forward }
               : undefined,
      });
   }
}
