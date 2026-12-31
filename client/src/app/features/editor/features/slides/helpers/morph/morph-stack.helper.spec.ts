import { type StackedPair, type StackedSingle, stackMorph } from './morph-stack.helper';

const names = (pairs: StackedPair[], singles: Array<StackedSingle<string>>, t: number, reversed = false): string[] =>
   stackMorph(pairs, singles, t, reversed).map((l) => ('pair' in l ? l.pair : l.node));

describe('stackMorph', () => {
   it('puts a one-slide object right above what it covers on its own slide', () => {
      // Slide A: box, note, title. Slide B: box, badge, title.
      const pairs = [
         { key: 'title', a: 2, b: 2 },
         { key: 'box', a: 0, b: 0 },
      ];
      const singles: Array<StackedSingle<string>> = [
         { node: 'badge', side: 'b', at: 1 },
         { node: 'note', side: 'a', at: 1 },
      ];
      expect(names(pairs, singles, 0)).toEqual(['box', 'note', 'badge', 'title']);
      expect(names(pairs, singles, 1)).toEqual(['box', 'note', 'badge', 'title']);
   });

   it('keeps an object that covers nothing at the back', () => {
      expect(names([{ key: 'box', a: 1, b: 0 }], [{ node: 'panel', side: 'a', at: 0 }], 0)).toEqual(['panel', 'box']);
   });

   it('switches halfway where the slides disagree', () => {
      const pairs = [
         { key: 'x', a: 0, b: 1 },
         { key: 'y', a: 1, b: 0 },
      ];
      expect(names(pairs, [], 0.49)).toEqual(['x', 'y']);
      expect(names(pairs, [], 0.51)).toEqual(['y', 'x']);
   });

   it('stacks backwards exactly as forwards', () => {
      const pairs = [
         { key: 'p', a: 1, b: 3 },
         { key: 'q', a: 4, b: 1 },
      ];
      const singles: Array<StackedSingle<string>> = [
         { node: 'a0', side: 'a', at: 0 },
         { node: 'a2', side: 'a', at: 2 },
         { node: 'a5', side: 'a', at: 5 },
         { node: 'b0', side: 'b', at: 0 },
         { node: 'b2', side: 'b', at: 2 },
         { node: 'b4', side: 'b', at: 4 },
      ];
      const swappedPairs = pairs.map((p) => ({ key: p.key, a: p.b, b: p.a }));
      const swapped = singles.map((s): StackedSingle<string> => ({ ...s, side: s.side === 'a' ? 'b' : 'a' }));
      for (const t of [0, 0.3, 0.6, 1]) {
         expect(names(swappedPairs, swapped, 1 - t, true)).toEqual(names(pairs, singles, t));
      }
   });
});
