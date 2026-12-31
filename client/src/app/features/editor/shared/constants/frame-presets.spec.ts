import { DEFAULT_FRAME_PRESET, framePreset, lockToRatio } from './frame-presets';

describe('frame presets', () => {
   it('draws a free-form frame unless a page size is picked', () => {
      expect(DEFAULT_FRAME_PRESET).toBe('free');
      expect(framePreset(DEFAULT_FRAME_PRESET).ratio).toBeNull();
   });

   it('keeps a locked frame in proportion, whichever way it is dragged', () => {
      expect(lockToRatio(160, 10, 16 / 9)).toEqual({ dx: 160, dy: 90 });
      expect(lockToRatio(-160, -10, 16 / 9)).toEqual({ dx: -160, dy: -90 });
      expect(lockToRatio(10, 90, 16 / 9)).toEqual({ dx: 160, dy: 90 });
   });
});
