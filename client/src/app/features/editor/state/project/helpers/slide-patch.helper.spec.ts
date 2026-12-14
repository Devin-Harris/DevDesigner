import type { SlideConfig } from '@devdesigner/shared';
import { applySlidePatch, mergeElementPatches, slideDiff, withSlidePatch } from './slide-patch.helper';

const slide = (over: Partial<SlideConfig> = {}): SlideConfig =>
   ({ order: 2, presentation: 'Deck', notes: 'n', transition: { type: 'fade' }, ...over }) as SlideConfig;

describe('slide patches (perf round 2, RP5.3)', () => {
   it('sends only the keys that changed; a removed key is null', () => {
      expect(slideDiff(slide(), slide({ order: 5 }))).toEqual({ order: 5 });
      expect(slideDiff(slide(), { ...slide(), notes: undefined })).toEqual({ notes: null });
      expect(slideDiff(slide(), slide({ transition: { type: 'fade' } } as Partial<SlideConfig>))).toEqual({});
   });

   it('turns a full slide into a patch only when the element had one', () => {
      expect(withSlidePatch({ slide: slide({ order: 9 }), x: 1 }, slide())).toEqual({ x: 1, slidePatch: { order: 9 } });
      expect(withSlidePatch({ slide: slide() }, slide())).toEqual({});
      expect(withSlidePatch({ slide: slide() }, undefined)).toEqual({ slide: slide() });
      expect(withSlidePatch({ slide: null }, slide())).toEqual({ slide: null });
   });

   it('merges staged patches of one row key by key; a full slide replaces them', () => {
      expect(mergeElementPatches({ slidePatch: { order: 1 } }, { slidePatch: { notes: 'x' } })).toEqual({
         slidePatch: { order: 1, notes: 'x' },
      });
      expect(mergeElementPatches({ slidePatch: { order: 1 } }, { slide: slide() })).toEqual({ slide: slide() });
      expect(mergeElementPatches({ slide: slide() }, { slidePatch: { order: 7, notes: null } })).toEqual({
         slide: applySlidePatch(slide(), { order: 7, notes: null }),
      });
      expect(applySlidePatch(slide(), { notes: null })).not.toHaveProperty('notes');
   });
});
