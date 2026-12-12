import { sliceRuns, spliceRuns } from './rich-text.helper';

describe('sliceRuns / spliceRuns', () => {
   const runs = [{ text: 'red ', color: '#f00' }, { text: 'blue', color: '#00f' }];

   it('slices across runs keeping styles', () => {
      expect(sliceRuns(runs, 2, 6)).toEqual([
         { text: 'd ', color: '#f00' },
         { text: 'bl', color: '#00f' },
      ]);
   });

   it('splices styled runs into plain text', () => {
      expect(spliceRuns([{ text: 'ab' }], 1, 1, runs)).toEqual([
         { text: 'a' },
         { text: 'red ', color: '#f00' },
         { text: 'blue', color: '#00f' },
         { text: 'b' },
      ]);
   });

   it('replaces a selection', () => {
      expect(spliceRuns([{ text: 'plain' }], 0, 5, [{ text: 'x', color: '#f00' }])).toEqual([
         { text: 'x', color: '#f00' },
      ]);
   });
});
