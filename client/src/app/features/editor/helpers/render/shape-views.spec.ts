import {
   DEFAULT_THEME,
   defaultGrid,
   resolveThemedElements,
   serializeGrid,
   type CanvasElementModel,
   type ElementType,
} from '@devdesigner/shared';
import type { ShapeView, TextBlockView } from '../../models/shape-view.model';
import { buildShapeViews } from './shape-views';

const el = (id: string, over: Partial<CanvasElementModel>): CanvasElementModel =>
   ({
      id,
      type: 'rectangle',
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      angle: 0,
      strokeColor: '#000000',
      fillStyle: 'none',
      strokeWidth: 1,
      strokeStyle: 'solid',
      opacity: 100,
      zIndex: 0,
      ...over,
   }) as CanvasElementModel;

const line = {
   points: [
      { x: 0, y: 0 },
      { x: 200, y: 100 },
   ],
};

describe('theme colors on slides', () => {
   const { colors } = DEFAULT_THEME;
   const dark = { canvasBg: '#0d1017', text: '#e7ecf3', surface: '#161b23' };
   const slide = (over: Partial<CanvasElementModel> = {}): CanvasElementModel =>
      el('slide', { type: 'frame', slide: { order: 0, presentation: 'Deck', theme: DEFAULT_THEME }, ...over });
   const viewOf = (item: Partial<CanvasElementModel>, frame = slide()): ShapeView => {
      const themed = resolveThemedElements([frame, el('item', { slideId: 'slide', ...item })]);
      return buildShapeViews(themed, [], new Set(), dark).find((v) => v.id === 'item')!;
   };
   const inks = (block: TextBlockView | undefined): string[] => [
      ...new Set(block!.lines.flatMap((l) => l.spans?.map((sp) => sp.color) ?? [block!.color])),
   ];

   const outlined: [ElementType, Partial<CanvasElementModel>][] = [
      ['rectangle', {}],
      ['ellipse', {}],
      ['diamond', {}],
      ['triangle', {}],
      ['line', line],
      ['arrow', line],
      ['freedraw', line],
      ['frame', {}],
      ['embed', {}],
      ['code', { text: 'const a = 1;' }],
      ['grid', { text: serializeGrid(defaultGrid()) }],
   ];

   it.each(outlined)('draws a %s outline as picked, however close it is to the page', (type, over) => {
      expect(viewOf({ type, ...over, strokeColor: '$surface' }).stroke).toBe(colors.surface);
      expect(viewOf({ type, ...over, strokeColor: '$background' }).stroke).toBe(colors.background);
      expect(viewOf({ type, ...over, strokeColor: '$accent1' }).stroke).toBe(colors.accent1);
      const filled = slide({ backgroundColor: '$background', fillStyle: 'solid' });
      expect(viewOf({ type, ...over, strokeColor: '$surface' }, filled).stroke).toBe(colors.surface);
   });

   it.each(outlined)('still keeps a plain color on a %s readable against the page', (type, over) => {
      expect(viewOf({ type, ...over, strokeColor: '#1e1e1e' }).stroke).toBe(dark.text);
      expect(viewOf({ type, ...over, strokeColor: colors.surface }).stroke).toBe(dark.text);
   });

   it('gives arrowheads and pen strokes the outline color', () => {
      expect(viewOf({ type: 'arrow', ...line, strokeColor: '$surface' }).markerColor).toBe(colors.surface);
      expect(viewOf({ type: 'freedraw', ...line, strokeColor: '$surface' }).fill).toBe(colors.surface);
   });

   it('keeps text readable when it shares a theme color with the outline', () => {
      const themed = { text: 'Hello', strokeColor: '$surface' };
      for (const type of ['rectangle', 'ellipse', 'diamond', 'triangle', 'embed', 'frame'] as const) {
         expect([type, inks(viewOf({ type, ...themed }).label)]).toEqual([type, [dark.text]]);
      }
      expect(inks(viewOf({ type: 'arrow', ...line, ...themed }).label)).toEqual([dark.text]);
      expect(inks(viewOf({ type: 'text', ...themed }).text)).toEqual([dark.text]);
      const runs = [{ text: 'Hel', color: '$surface' }, { text: 'lo' }];
      expect(inks(viewOf({ type: 'text', ...themed, runs }).text)).toEqual([dark.text]);

      const grid = { ...defaultGrid(), cells: defaultGrid().cells.map((row) => row.map(() => 'Hello')) };
      const cells = viewOf({ type: 'grid', text: serializeGrid(grid), strokeColor: '$surface' }).grid!.cells;
      expect(new Set(cells.flatMap(inks))).toEqual(new Set([dark.text]));
   });
});
