// Layout frames go out in one insert-content instead of one POST each (perf round 2,
// RP6.3 / PM-1). Parity: everything a POST body carried comes back from the import
// parser unchanged, for every built-in layout set's layouts and master, so the server
// stores the same rows; ids and stacking are the ones sent.
import {
  BUILT_IN_LAYOUT_SETS,
  LAYOUT_KINDS,
  parseProjectExport,
  themeLayoutItems,
  type CanvasElementModel,
  type SchemaModel,
} from '@devdesigner/shared';
import type { DevDesignerApi } from './api';
import { PendingElements, frameDto, itemDto } from './design-tools';
import type { Frame } from './presentation-tools';

const anchor = {
  id: 'f0',
  type: 'frame',
  x: 100,
  y: 50,
  width: 1280,
  height: 720,
  strokeColor: '$muted',
  zIndex: 4,
  slide: { order: 0, presentation: 'Deck' },
} as unknown as Frame;

function capture(): { api: DevDesignerApi; bodies: Array<{ path: string; body: { file: unknown } }> } {
  const bodies: Array<{ path: string; body: { file: unknown } }> = [];
  const api = {
    post: jest.fn(async (path: string, body: { file: unknown }) => {
      bodies.push({ path, body });
      return { mutations: [] };
    }),
  } as unknown as DevDesignerApi;
  return { api, bodies };
}

/** Every field the create body set, as the import parser reads it back. */
function expectSameAfterParse(sent: CanvasElementModel[], file: unknown): void {
  const parsed = parseProjectExport(file).schema.elements;
  expect(parsed.map((e) => e.id)).toEqual(sent.map((e) => e.id));
  sent.forEach((dto, i) => {
    for (const [key, value] of Object.entries(dto)) {
      if (value === undefined) continue;
      expect({ key, value: (parsed[i] as unknown as Record<string, unknown>)[key] }).toEqual({ key, value });
    }
  });
}

describe('layout frames in one import (RP6.3)', () => {
  it.each(BUILT_IN_LAYOUT_SETS.map((set) => [set.name, set] as const))(
    'keeps every field of the %s layouts and master',
    async (_name, set) => {
      const { api, bodies } = capture();
      const pending = new PendingElements({ elements: [{ zIndex: 9 } as CanvasElementModel] } as Pick<SchemaModel, 'elements'>);
      let order = -2;
      const blank = pending.add(frameDto(anchor, { order: order++, layoutName: 'Blank', defaultLayout: true, layoutKind: 'blank' }, true));
      const master = pending.add(frameDto(anchor, { order: order++, layoutName: 'Master', master: true }, false));
      const k = anchor.height / 720;
      for (const kind of LAYOUT_KINDS) {
        const items = themeLayoutItems(set, kind);
        if (!items || kind === 'blank') continue;
        const frame = pending.add(frameDto(anchor, { order: order++, layoutName: kind, layoutKind: kind, layoutSetId: set.id }, true));
        for (const item of items) pending.add(itemDto(item, frame.id, anchor.x, anchor.y, anchor.width, k));
      }
      for (const extra of set.extraLayouts ?? []) {
        const frame = pending.add(frameDto(anchor, { order: order++, layoutName: extra.name, layoutSetId: set.id }, true));
        for (const item of extra.items) pending.add(itemDto(item, frame.id, anchor.x, anchor.y, anchor.width, k));
      }
      for (const item of set.master ?? []) pending.add(itemDto(item, master.id, master.x, master.y, master.width, k));

      const sent = await pending.send(api, 'p');
      expect(bodies.map((b) => b.path)).toEqual(['/projects/p/insert-content']);
      // Stacked above the project's top element, in the order they were added.
      expect(sent.map((e) => e.zIndex)).toEqual(sent.map((_, i) => 10 + i));
      expect(blank.slide?.defaultLayout).toBe(true);
      expect(sent.length).toBeGreaterThan(3);
      expectSameAfterParse(sent, bodies[0].body.file);
    },
  );

  it('sends nothing when nothing was added', async () => {
    const { api, bodies } = capture();
    expect(await new PendingElements({ elements: [] }).send(api, 'p')).toEqual([]);
    expect(bodies).toEqual([]);
  });
});
