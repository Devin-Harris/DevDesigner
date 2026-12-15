import { SpatialIndex, levelFor, levelScale, tileBox, tileWorld, tilesCovering } from './overview-tiles.helper';
import { TILE_PX } from '../overview.constants';

describe('overview tile levels', () => {
   it('draws at least as sharp as the screen (levels step by √2)', () => {
      for (const zoom of [0.03, 0.1, 0.2, 0.33]) {
         for (const dpr of [1, 1.5, 2]) {
            const scale = levelScale(levelFor(zoom, dpr));
            expect(scale).toBeGreaterThanOrEqual(zoom * dpr - 1e-9);
            expect(scale).toBeLessThan(zoom * dpr * Math.SQRT2 + 1e-9);
         }
      }
   });

   it('keeps one level across small zoom changes', () => {
      expect(levelFor(0.2, 1)).toBe(levelFor(0.19, 1));
   });

   it('lays tiles edge to edge', () => {
      const a = tileBox({ level: -4, i: 0, j: 0 });
      const b = tileBox({ level: -4, i: 1, j: 0 });
      expect(a.x1).toBe(b.x0);
      expect(a.x1 - a.x0).toBe(tileWorld(-4));
      expect(tileWorld(-4) * levelScale(-4)).toBeCloseTo(TILE_PX);
   });

   it('covers the view (and a ring around it), nearest the centre first', () => {
      const view = { x0: 100, y0: 100, x1: 3000, y1: 2000 };
      const level = -4;
      const w = tileWorld(level);
      const keys = tilesCovering(view, level, 1);
      const boxes = keys.map(tileBox);
      // Every corner of the view lies in some tile.
      for (const [x, y] of [
         [view.x0, view.y0],
         [view.x1, view.y1],
      ]) {
         expect(boxes.some((b) => x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1)).toBe(true);
      }
      expect(boxes.some((b) => b.x0 <= view.x0 - w)).toBe(true);
      const centre = { x: (view.x0 + view.x1) / 2, y: (view.y0 + view.y1) / 2 };
      const first = boxes[0];
      expect(Math.abs((first.x0 + first.x1) / 2 - centre.x)).toBeLessThanOrEqual(w);
   });
});

describe('SpatialIndex', () => {
   const item = (id: string, x0: number, y0: number, x1: number, y1: number) => ({ id, box: { x0, y0, x1, y1 } });

   it('finds the items meeting a box, each once, in their original order', () => {
      const items = [item('a', 0, 0, 100, 100), item('b', 5000, 0, 5100, 100), item('c', 50, 50, 3000, 80)];
      const index = new SpatialIndex(items);
      expect(index.query({ x0: 60, y0: 60, x1: 70, y1: 70 }).map((i) => i.id)).toEqual(['a', 'c']);
      expect(index.query({ x0: 2500, y0: 0, x1: 2600, y1: 100 }).map((i) => i.id)).toEqual(['c']);
      expect(index.query({ x0: 9000, y0: 9000, x1: 9100, y1: 9100 })).toEqual([]);
   });

   it('finds huge items and answers huge queries', () => {
      const giant = item('giant', -50_000, -50_000, 50_000, 50_000);
      const small = item('small', 10, 10, 20, 20);
      const index = new SpatialIndex([giant, small]);
      expect(index.query({ x0: 15, y0: 15, x1: 16, y1: 16 }).map((i) => i.id)).toEqual(['giant', 'small']);
      expect(index.query({ x0: -1e6, y0: -1e6, x1: 1e6, y1: 1e6 }).map((i) => i.id)).toEqual(['giant', 'small']);
   });
});
