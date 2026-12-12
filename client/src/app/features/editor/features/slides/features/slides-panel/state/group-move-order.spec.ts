import { groupMoveOrder } from './slide-card-drag';

describe('groupMoveOrder', () => {
   it('moves a selected block down past the target, keeping its order', () => {
      // Slides 0 and 2 selected; slide 0 dragged onto the last slot.
      expect(groupMoveOrder(5, 0, 4, new Set([0, 2]))).toEqual([1, 3, 4, 0, 2]);
   });

   it('moves a selected block up before the target', () => {
      expect(groupMoveOrder(5, 3, 0, new Set([3, 4]))).toEqual([3, 4, 0, 1, 2]);
   });

   it('closes up the block when dropped in place', () => {
      expect(groupMoveOrder(4, 1, 1, new Set([1, 3]))).toEqual([0, 1, 3, 2]);
   });
});
