import { isDiffAnimation } from '@devdesigner/shared';
import { withoutEmbeddedFonts } from '../../../../../helpers/font-embed.helper';
import { slideAtStep, type RenderedSlide } from '../../../services/slide-render.service';
import { playGroup, undoGroup } from './step-animator';
import type { TransitionRunner } from './transition-runner';

const TAGS = ['data-eid', 'data-tid', 'data-seq'];

function parseSvg(markup: string): Document | null {
   const doc = new DOMParser().parseFromString(withoutEmbeddedFonts(markup), 'image/svg+xml');
   return doc.querySelector('parsererror') ? null : doc;
}

function isTarget(el: Element, ids: ReadonlySet<string>): boolean {
   return TAGS.some((t) => ids.has(el.getAttribute(t) ?? '\u0000'));
}

/** `slide` with the objects `ids` taken out (of its picture and its morphing items). */
function withoutTargets(slide: RenderedSlide, ids: ReadonlySet<string>): RenderedSlide {
   if (!ids.size) return slide;
   const doc = parseSvg(slide.svg);
   if (doc) {
      for (const el of Array.from(doc.querySelectorAll(TAGS.map((t) => `[${t}]`).join(',')))) {
         if (isTarget(el, ids)) el.remove();
      }
   }
   return {
      ...slide,
      svg: doc ? new XMLSerializer().serializeToString(doc) : slide.svg,
      items: slide.items.filter((i) => !ids.has(i.id)),
   };
}

/** A picture holding only the objects `ids` (no background), to animate over another layer. */
function onlyTargets(markup: string, ids: ReadonlySet<string>): string {
   const doc = parseSvg(markup);
   if (!doc?.documentElement) return markup;
   const prune = (node: Element): void => {
      for (const child of Array.from(node.children)) {
         const tag = child.tagName.toLowerCase();
         if (tag === 'defs' || tag === 'style' || isTarget(child, ids)) continue;
         const holds = TAGS.some((t) => Array.from(child.querySelectorAll(`[${t}]`)).some((d) => isTarget(d, ids)));
         if (holds) prune(child);
         else child.remove();
      }
   };
   prune(doc.documentElement);
   return new XMLSerializer().serializeToString(doc);
}

/**
 * Move a slide from build step `from` to `to` on `runner`'s overlay. One step forward plays
 * that group's animations (a code block's diff reveal morphs); one back undoes it quickly
 * (pen strokes undraw);
 * a longer jump cross-fades. `urlFor(step)` is the picture of the slide at a step and
 * `commit` applies the final step once the motion has ended. Shared by present mode and
 * the animation preview in the slide panel.
 */
export async function playSlideStep(
   runner: TransitionRunner,
   slide: RenderedSlide,
   from: number,
   to: number,
   urlFor: (step: number) => string,
   commit: () => void
): Promise<void> {
   if (to === from) {
      return;
   }
   if (slide.maxStep > 0 && Math.abs(to - from) === 1) {
      const forward = to > from;
      const k = forward ? to : from;
      const group = slide.plan.groups[k - 1];
      const mix = slide.mixSvgs[k];
      // A code block revealing its diff morphs from the original code to the diff (and
      // back), so the whole step plays as a morph between the two states.
      if (group?.entries.some((e) => isDiffAnimation(e.animation))) {
         // Other objects animating in the same step (with or after the diff) play their own
         // effects on a live layer over the morph, and are left out of the morph itself.
         // Backwards only drawn pen strokes need that (they undraw); the rest just morphs.
         const drawn = new Set(
            group.entries.filter((e) => e.animation.effect === 'draw').map((e) => e.animation.target)
         );
         const others = mix
            ? group.entries.filter((e) => !isDiffAnimation(e.animation) && (forward || drawn.has(e.animation.target)))
            : [];
         const ids = new Set(others.map((e) => e.animation.target));
         const diffEnd = Math.max(0, ...group.entries.filter((e) => isDiffAnimation(e.animation)).map((e) => e.end));
         const fromSlide = slideAtStep(slide, from);
         const toSlide = slideAtStep(slide, to);
         const own = { ...group, entries: others };
         await runner.run({
            fromUrl: urlFor(from),
            toUrl: urlFor(to),
            duration: forward ? Math.max(200, others.length ? diffEnd : group.duration) : 320,
            easing: 'ease-in-out',
            setup: (_out, inc, animate) => animate(inc, [{ opacity: 0 }, { opacity: 1 }]),
            commit,
            morph: {
               from: withoutTargets(fromSlide, ids),
               to: withoutTargets(toSlide, ids),
               reversed: !forward,
            },
            live: others.length
               ? {
                    markup: onlyTargets(mix, ids),
                    width: slide.width,
                    height: slide.height,
                    play: (svg, add) => (forward ? playGroup : undoGroup)(svg, slide, own, add).duration,
                 }
               : undefined,
         });
         return;
      }
      if (group && mix) {
         await runner.run({
            fromUrl: '',
            toUrl: '',
            duration: 0,
            easing: 'linear',
            setup: () => undefined,
            commit,
            live: {
               markup: mix,
               width: slide.width,
               height: slide.height,
               play: (svg, add) => (forward ? playGroup : undoGroup)(svg, slide, group, add).duration,
            },
         });
         return;
      }
   }
   await runner.run({
      fromUrl: urlFor(from),
      toUrl: urlFor(to),
      duration: 280,
      easing: 'ease',
      setup: (_out, inc, animate) => animate(inc, [{ opacity: 0 }, { opacity: 1 }]),
      commit,
   });
}
