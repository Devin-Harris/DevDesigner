import type { CanvasElementModel, SchemaModel } from '@devdesigner/shared';
import { applyLayouts, placeholderCopies } from './presentation-tools';
import type { DevDesignerApi } from './api';

const el = (p: Partial<CanvasElementModel> & { id: string }): CanvasElementModel =>
  ({ type: 'text', x: 0, y: 0, width: 100, height: 40, angle: 0, zIndex: 0, ...p }) as CanvasElementModel;

const layout = el({ id: 'L', type: 'frame', x: 1000, y: 0, width: 1280, height: 720, slide: { order: 0, layout: true } as never });
const schema = (frames: CanvasElementModel[]): SchemaModel =>
  ({
    tables: [],
    relationships: [],
    sequenceDiagrams: [],
    lifelines: [],
    sequenceMessages: [],
    notes: [],
    elements: [
      layout,
      el({ id: 'body2', slideId: 'L', x: 1100, y: 400, placeholder: { role: 'body' } as never }),
      el({ id: 'title', slideId: 'L', x: 1080, y: 60, placeholder: { role: 'title' } as never, zIndex: 7 }),
      el({ id: 'body1', slideId: 'L', x: 1100, y: 200, placeholder: { role: 'body' } as never }),
      el({ id: 'deco', slideId: 'L', type: 'rectangle' }),
      ...frames,
    ],
  }) as unknown as SchemaModel;

describe('slides on layouts (perf round 2, PM-1)', () => {
  it('copies each placeholder onto the slide, filled by role in reading order', () => {
    const frame = el({ id: 'F', type: 'frame', x: 0, y: 0, slide: { order: 3 } as never });
    const copies = placeholderCopies(schema([frame]), frame, layout, { title: 'Hello', body: ['one', 'two'] });
    expect(copies.map((c) => [c.placeholder?.role, c.placeholder?.of, c.text, c.x, c.y, c.slideId])).toEqual([
      ['title', 'title', 'Hello', 80, 60, 'F'],
      ['body', 'body1', 'one', 100, 200, 'F'],
      ['body', 'body2', 'two', 100, 400, 'F'],
    ]);
    expect('zIndex' in copies[0]).toBe(false);
  });

  it('places any number of slides with two requests', async () => {
    const frames = [0, 1, 2].map((i) => el({ id: `F${i}`, type: 'frame', slide: { order: i, presentation: 'P' } as never }));
    const patch = jest.fn(async () => ({}));
    const post = jest.fn(async () => ({ mutations: [] }));
    const api = { patch, post } as unknown as DevDesignerApi;
    await applyLayouts(
      api,
      'proj',
      schema(frames),
      frames.map((frame) => ({ frame, layout, fill: { title: frame.id } })),
    );
    expect(patch).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
    const dto = (patch.mock.calls[0] as unknown[])[1] as { elements: Array<{ id: string; slide: { layoutId: string; order: number } }> };
    expect(dto.elements.map((e) => [e.id, e.slide.layoutId, e.slide.order])).toEqual([
      ['F0', 'L', 0],
      ['F1', 'L', 1],
      ['F2', 'L', 2],
    ]);
    const body = (post.mock.calls[0] as unknown[])[1] as { file: { schema: SchemaModel }; linkExisting: boolean };
    expect(body.linkExisting).toBe(true);
    expect(body.file.schema.elements).toHaveLength(9);
    expect(new Set(body.file.schema.elements.map((e) => e.id)).size).toBe(9);
    expect(body.file.schema.elements.map((e) => e.zIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });
});
