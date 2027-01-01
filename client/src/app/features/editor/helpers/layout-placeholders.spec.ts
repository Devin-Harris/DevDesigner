import type { CanvasElementModel } from '@devdesigner/shared';
import { placeholderAfter } from './layout-placeholders';

const box = (id: string, x: number, y: number, slideId = 's'): CanvasElementModel =>
   ({ id, type: 'text', x, y, slideId, placeholder: { of: `slot-${id}` } }) as CanvasElementModel;

describe('placeholderAfter', () => {
   const items = [box('right', 500, 202), box('title', 0, 0), box('left', 0, 200), box('other', 0, 50, 's2')];

   it('goes down the slide, then left to right, and wraps round', () => {
      expect(placeholderAfter(items, 'title', 1)?.id).toBe('left');
      expect(placeholderAfter(items, 'left', 1)?.id).toBe('right');
      expect(placeholderAfter(items, 'right', 1)?.id).toBe('title');
      expect(placeholderAfter(items, 'title', -1)?.id).toBe('right');
   });

   it('is null for the only placeholder on a slide, and for other text', () => {
      expect(placeholderAfter(items, 'other', 1)).toBeNull();
      expect(placeholderAfter(items, null, 1)).toBeNull();
   });
});
