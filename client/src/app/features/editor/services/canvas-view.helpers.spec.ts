import { cullArea } from './canvas-view.helpers';

describe('cullArea', () => {
   const view = { x0: 0, y0: 0, x1: 100, y1: 200 };

   it('draws a wide margin around the view, so a pan rarely changes the DOM', () => {
      expect(cullArea(view, () => 200)).toEqual({ x0: -75, y0: -150, x1: 175, y1: 350 });
   });

   it('draws a narrow one when the wide one would hold hundreds of items', () => {
      const count = jest.fn(() => 201);
      expect(cullArea(view, count)).toEqual({ x0: -25, y0: -50, x1: 125, y1: 250 });
      expect(count).toHaveBeenCalledWith({ x0: -75, y0: -150, x1: 175, y1: 350 });
   });
});
