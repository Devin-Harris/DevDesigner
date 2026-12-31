import type { CanvasElementModel, TableModel } from '@devdesigner/shared';
import { CULL_THRESHOLD, cullArea, totalDrawCost } from './canvas-view.helpers';

describe('cullArea', () => {
   const view = { x0: 0, y0: 0, x1: 100, y1: 200 };

   it('draws a wide margin around the view, so a pan rarely changes the DOM', () => {
      expect(cullArea(view, () => 2000)).toEqual({ x0: -75, y0: -150, x1: 175, y1: 350 });
   });

   it('draws a narrow one when the wide one would be a lot to draw', () => {
      const cost = jest.fn(() => 2001);
      expect(cullArea(view, cost)).toEqual({ x0: -25, y0: -50, x1: 125, y1: 250 });
      expect(cost).toHaveBeenCalledWith({ x0: -75, y0: -150, x1: 175, y1: 350 });
   });
});

describe('totalDrawCost', () => {
   const element = (type: string, x: number, text = '') =>
       
      ({ type, x, y: 0, width: 100, height: 100, text }) as CanvasElementModel;

   it('counts a page of code for what it takes to draw, not as one item', () => {
      const code = Array.from({ length: 120 }, (_, i) => element('code', i * 200, 'x'.repeat(400)));
      const boxes = Array.from({ length: 120 }, (_, i) => element('rectangle', i * 200));
      expect(totalDrawCost(code, [])).toBeGreaterThan(CULL_THRESHOLD);
      expect(totalDrawCost(boxes, [])).toBeLessThan(CULL_THRESHOLD);
   });

   it('leaves out what lies outside the area', () => {
      const all = [element('rectangle', 0), element('rectangle', 5000)];
      const near = { x0: 0, y0: 0, x1: 200, y1: 200 };
      expect(totalDrawCost(all, [], near)).toBe(totalDrawCost([all[0]], []));
   });

   it('grows with the columns of a table', () => {
       
      const table = (n: number) => ({ columns: Array.from({ length: n }, () => ({})) }) as unknown as TableModel;
      expect(totalDrawCost([], [table(10)])).toBeGreaterThan(totalDrawCost([], [table(2)]));
   });
});
