import { freeSpot } from './free-spot.helper';

const size = { width: 100, height: 50 };
const margin = { x: 10, y: 10 };

describe('freeSpot', () => {
   it('keeps the asked-for place when nothing is there', () => {
      expect(freeSpot({ x: 5, y: 5 }, size, [], margin)).toEqual({ x: 5, y: 5 });
   });

   it('moves the least it can to clear what is in the way', () => {
      const taken = [{ x0: 0, y0: 0, x1: 100, y1: 50 }];
      const p = freeSpot({ x: 0, y: 0 }, size, taken, margin);
      expect(Math.hypot(p.x, p.y)).toBeLessThanOrEqual(75);
      expect(p.x >= 110 || p.x <= -110 || p.y >= 60 || p.y <= -60).toBe(true);
   });

   it('goes right of everything when the area around is full', () => {
      const taken = [{ x0: -5000, y0: -5000, x1: 5000, y1: 5000 }];
      expect(freeSpot({ x: 0, y: 0 }, size, taken, margin)).toEqual({ x: 5010, y: 0 });
   });
});
