import type { CanvasElementModel, TableModel } from '@devdesigner/shared';
import { buildShapeViews } from '../../../helpers/render';
import { FALLBACK_THEME } from '../../../helpers/diagram-svg/diagram-svg-base.helper';
import { itemMeetsBox, itemsMeet, overviewHits, overviewItems, tileSvg, type OverviewSceneInput } from './overview-scene.helper';

function element(overrides: Partial<CanvasElementModel>): CanvasElementModel {
   return {
      id: 'el',
      type: 'rectangle',
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      angle: 0,
      strokeColor: '#131720',
      fillStyle: 'solid',
      strokeWidth: 2,
      strokeStyle: 'solid',
      opacity: 100,
      zIndex: 1,
      ...overrides,
   };
}

function table(overrides: Partial<TableModel>): TableModel {
   return {
      id: 'tbl',
      name: 'users',
      x: 0,
      y: 0,
      columns: [
         { id: 'c1', name: 'id', dataType: { name: 'INT' }, isPrimaryKey: true, isNullable: false, isUnique: true, isAutoIncrement: true },
      ],
      ...overrides,
   } as TableModel;
}

function scene(elements: CanvasElementModel[], tables: TableModel[] = []): OverviewSceneInput {
   return {
      views: buildShapeViews(elements, tables, new Set()),
      tables,
      connectors: [],
      diagrams: [],
      lifelines: [],
      messages: [],
      layers: { z: new Map(), segmentOf: new Map(), segments: 1 },
      connectorTables: new Map(),
      domOnly: (v) => !!v.embed,
      scrollOf: () => ({ x: 0, y: 0 }),
   };
}

describe('overviewItems', () => {
   it('stacks like the DOM: frames, content, tables, then lines', () => {
      const items = overviewItems(
         scene(
            [
               element({ id: 'arrow', type: 'arrow', x: 0, y: 0, width: 100, height: 0, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }),
               element({ id: 'frame', type: 'frame', x: -50, y: -50, width: 400, height: 300, zIndex: 0 }),
               element({ id: 'rect', zIndex: 2 }),
            ],
            [table({ id: 'tbl', x: 200, y: 0 })]
         )
      );
      expect(items.map((i) => i.id)).toEqual(['frame', 'rect', 'tbl', 'arrow']);
      expect(items.find((i) => i.id === 'arrow')?.path?.length).toBeGreaterThanOrEqual(2);
   });

   it('pads a frame for its name strip and keeps the drawn object as the change key', () => {
      const input = scene([element({ id: 'frame', type: 'frame', x: 0, y: 0, width: 400, height: 300 })]);
      const [frame] = overviewItems(input);
      expect(frame.box.y0).toBeLessThan(-20);
      expect(frame.key).toBe(input.views[0]);
   });
});

describe('footprints', () => {
   const items = overviewItems(
      scene([
         element({ id: 'diag', type: 'line', x: 0, y: 0, width: 1000, height: 1000, points: [{ x: 0, y: 0 }, { x: 1000, y: 1000 }] }),
         element({ id: 'corner', x: 800, y: 50, width: 100, height: 60, zIndex: 2 }),
         element({ id: 'onLine', x: 480, y: 480, width: 40, height: 40, zIndex: 3 }),
      ])
   );
   const byId = new Map(items.map((i) => [i.id, i]));

   it('measures a line by its course, not its box', () => {
      // Inside the diagonal's box, nowhere near the line itself.
      expect(itemsMeet(byId.get('diag')!, byId.get('corner')!)).toBe(false);
      expect(itemsMeet(byId.get('diag')!, byId.get('onLine')!)).toBe(true);
      expect(itemMeetsBox(byId.get('diag')!, { x0: 900, y0: 0, x1: 1000, y1: 100 })).toBe(false);
      expect(itemMeetsBox(byId.get('diag')!, { x0: 490, y0: 490, x1: 510, y1: 510 })).toBe(true);
   });

   it('finds everything under a point, topmost first', () => {
      const hits = overviewHits(items, { x: 500, y: 500 }, 4, (id) => id !== 'corner');
      expect(hits.map((h) => h.id)).toEqual(['diag', 'onLine']);
      expect(overviewHits(items, { x: 850, y: 400 }, 4, () => false)).toEqual([]);
   });
});

describe('tileSvg', () => {
   it("draws the tile's items in its world rect at its pixel size", () => {
      const items = overviewItems(scene([element({ id: 'rect', x: 10, y: 10 })], [table({ id: 'tbl', x: 300, y: 0 })]));
      const svg = tileSvg(items, { x0: 0, y0: 0, x1: 512, y1: 512 }, 256, 256, {
         theme: FALLBACK_THEME,
         imageData: new Map(),
         sequences: { diagrams: [], lifelines: [], messages: [] },
      });
      const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
      expect(doc.getElementsByTagName('parsererror').length).toBe(0);
      const root = doc.documentElement;
      expect(root.getAttribute('viewBox')).toBe('0 0 512 512');
      expect(root.getAttribute('width')).toBe('256');
      expect(doc.querySelector('[data-eid="rect"]')).not.toBeNull();
      expect(doc.querySelector('[data-tid="tbl"]')).not.toBeNull();
   });
});
