import { type CanvasElementModel, DEFAULT_THEME } from '@devdesigner/shared';
import { ensureDeckDefaults } from './deck-defaults';

type Store = Parameters<typeof ensureDeckDefaults>[0];

const frame = (id: string, slide: object): CanvasElementModel =>
   ({ id, type: 'frame', x: 0, y: 0, width: 10, height: 10, fillStyle: 'none', slide }) as unknown as CanvasElementModel;

/** A deck with a master and a default layout whose one slide has no theme or layout yet. */
function deck(slideId: string) {
   const kept = { presentation: 'Deck', theme: DEFAULT_THEME, layout: true };
   const frames = [
      frame(slideId + '-master', { ...kept, order: -2, master: true, masterBackground: true }),
      frame(slideId + '-blank', { ...kept, order: -1, defaultLayout: true, layoutKind: 'blank' }),
      frame(slideId, { presentation: 'Deck', order: 0 }),
   ];
   const patch = jest.fn(async () => undefined);
   const store = {
      canEdit: () => true,
      slideFrames: () => frames,
      presentationThemes: () => new Map(),
      addElementSilently: jest.fn(async () => null),
      patchElementSilently: patch,
   } as unknown as Store;
   return { store, patch, frames };
}

describe('ensureDeckDefaults', () => {
   afterEach(() => jest.restoreAllMocks());

   it('gives a slide without them the theme and the default layout', async () => {
      const { store, patch } = deck('s1');
      await ensureDeckDefaults(store, 'ink');
      expect(patch).toHaveBeenCalledTimes(1);
      expect(patch).toHaveBeenCalledWith('s1', { slide: expect.objectContaining({ layoutId: 's1-blank' }) });
   });

   it('does not repeat a save that was refused right away (it looped forever)', async () => {
      const { store, patch } = deck('s2');
      const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
      // Refused and rolled back: the same settings come round again.
      for (let i = 0; i < 5; i++) await ensureDeckDefaults(store, 'ink');
      expect(patch).toHaveBeenCalledTimes(1);
      now.mockReturnValue(1_000_000 + 61_000);
      await ensureDeckDefaults(store, 'ink');
      expect(patch).toHaveBeenCalledTimes(2);
   });

   it('fills in again at once when the settings changed', async () => {
      const { store, patch, frames } = deck('s3');
      await ensureDeckDefaults(store, 'ink');
      frames[2] = frame('s3', { presentation: 'Deck', order: 4 });
      await ensureDeckDefaults(store, 'ink');
      expect(patch).toHaveBeenCalledTimes(2);
   });
});
