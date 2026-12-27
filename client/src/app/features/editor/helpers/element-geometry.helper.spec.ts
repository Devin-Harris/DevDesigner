import type { CanvasElementModel } from '@devdesigner/shared';
import { elementBox, sameBoxes } from './element-geometry.helper';
import { clearTextMetricsCaches } from './text-metrics';

describe('sameBoxes', () => {
   const box = (x0: number) => ({ x0, y0: 0, x1: x0 + 10, y1: 10 });

   it('treats freshly built boxes with the same coordinates as equal', () => {
      expect(sameBoxes([box(0), box(20)], [box(0), box(20)])).toBe(true);
   });

   it('notices a moved, added or reordered box', () => {
      expect(sameBoxes([box(0)], [box(1)])).toBe(false);
      expect(sameBoxes([box(0)], [box(0), box(20)])).toBe(false);
      expect(sameBoxes([box(0), box(20)], [box(20), box(0)])).toBe(false);
   });
});

describe('elementBox', () => {
   const row = (x: number) => ({ id: 'a', type: 'rectangle', x, y: 5, width: 20, height: 10 }) as CanvasElementModel;

   it('works out a box once per row, and again for the row that replaces it', () => {
      const el = row(1);
      const box = elementBox(el);
      expect(box).toEqual({ x0: 1, y0: 5, x1: 21, y1: 15 });
      expect(elementBox(el)).toBe(box);
      expect(elementBox(row(2))).toEqual({ x0: 2, y0: 5, x1: 22, y1: 15 });
   });

   it('measures again once a web font has loaded', () => {
      const el = row(1);
      const box = elementBox(el);
      clearTextMetricsCaches();
      expect(elementBox(el)).not.toBe(box);
      expect(elementBox(el)).toEqual(box);
   });
});
