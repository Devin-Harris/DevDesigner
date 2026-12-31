import type { CanvasElementModel, SlideTransition } from '@devdesigner/shared';
import { buildDiagramSvg } from '../../../helpers/diagram-svg.helper';
import { MorphStage } from './morph-stage';
import type { RenderedSlide, SlideItem } from './slide-render.service';

// jsdom has no SVGGElement; its generic SVG element is all the stage needs.
(globalThis as { SVGGElement?: unknown }).SVGGElement ??= SVGElement;

const W = 400;
const H = 300;

function shape(id: string, zIndex: number, over: Partial<CanvasElementModel> = {}): CanvasElementModel {
   return {
      id,
      type: 'rectangle',
      x: 50,
      y: 50,
      width: 100,
      height: 80,
      angle: 0,
      strokeColor: '#000000',
      backgroundColor: '#ff0000',
      fillStyle: 'solid',
      strokeWidth: 1,
      strokeStyle: 'solid',
      opacity: 100,
      zIndex,
      ...over,
   } as CanvasElementModel;
}

/** A slide holding `elements`; the ones with a `morphId` pair with the same id on the other slide. */
function slide(id: string, elements: CanvasElementModel[]): RenderedSlide {
   const built = buildDiagramSvg(
      [],
      [],
      elements,
      { diagrams: [], lifelines: [], messages: [] },
      {
         x: 0,
         y: 0,
         width: W,
         height: H,
      }
   );
   return {
      id,
      width: W,
      height: H,
      originX: 0,
      originY: 0,
      svg: built.svg,
      transition: { type: 'morph', duration: 300, easing: 'linear' } as SlideTransition,
      items: elements.map((e): SlideItem => ({
         id: e.id,
         key: e.morphId ?? `tag:solo-${e.id}`,
         kind: 'element',
         type: e.type,
         text: e.text ?? '',
         cx: e.x + e.width / 2,
         cy: e.y + e.height / 2,
         w: e.width,
         h: e.height,
         angle: 0,
         element: e,
      })),
      relationships: [],
      sequences: { diagrams: [], lifelines: [], messages: [] },
      imageData: new Map(),
   } as unknown as RenderedSlide;
}

/** Ids of the objects the stage shows, back to front. */
function painted(stage: MorphStage): string[] {
   return Array.from(stage.svg.querySelectorAll('[data-eid]')).map((n) => n.getAttribute('data-eid')!);
}

/** The order of `ids` at a few moments of the morph (each must be the same all the way). */
function orders(stage: MorphStage, ids: string[]): string[][] {
   return [0, 0.2, 0.49, 0.51, 0.8, 1].map((t) => {
      stage.update(t);
      return painted(stage).filter((id) => ids.includes(id));
   });
}

describe('MorphStage stacking', () => {
   // Slide 1: a card that is only there, and a morphing box on top of it with the same zIndex.
   const card = shape('card', 3);
   const box1 = shape('box1', 3, { morphId: 'tag:box' });
   const one = slide('s1', [card, box1]);
   const two = slide('s2', [shape('box2', 9, { morphId: 'tag:box', x: 200 })]);

   it('keeps a morphing object above what it covers, forwards', () => {
      for (const o of orders(new MorphStage(one, two), ['card', 'box2'])) expect(o).toEqual(['card', 'box2']);
   });

   it('keeps a morphing object above what it covers, backwards', () => {
      for (const o of orders(new MorphStage(two, one, true), ['card', 'box1'])) expect(o).toEqual(['card', 'box1']);
   });

   it('keeps tied morphing objects in their slide order, whatever order they were paired in', () => {
      // The upper box barely moves, so it is paired first.
      const from = slide('s1', [
         shape('low1', 0, { morphId: 'tag:low', x: 0 }),
         shape('top1', 0, { morphId: 'tag:top', x: 50 }),
      ]);
      const to = slide('s2', [
         shape('low2', 0, { morphId: 'tag:low', x: 250 }),
         shape('top2', 0, { morphId: 'tag:top', x: 51 }),
      ]);
      for (const o of orders(new MorphStage(from, to), ['low2', 'top2'])) expect(o).toEqual(['low2', 'top2']);
      for (const o of orders(new MorphStage(to, from, true), ['low1', 'top1'])) expect(o).toEqual(['low1', 'top1']);
   });
});
