import type {
   CanvasElementModel,
   ColumnModel,
   RelationshipModel,
   SequenceDiagramModel,
   TableModel,
} from '@devdesigner/shared';
import { buildDiagramSvg } from './diagram-svg.helper';
import { contentForFrame } from './frame-contents.helper';
import { FramePictureIndex, type PictureSource } from './frame-picture.helper';

const el = (id: string, over: Partial<CanvasElementModel> = {}): CanvasElementModel =>
   ({
      id,
      type: 'rectangle',
      x: 0,
      y: 0,
      width: 100,
      height: 50,
      angle: 0,
      strokeColor: '#000000',
      fillStyle: 'none',
      strokeWidth: 2,
      strokeStyle: 'solid',
      opacity: 100,
      zIndex: 0,
      ...over,
   }) as CanvasElementModel;

const slide = (id: string, over: Partial<CanvasElementModel> = {}): CanvasElementModel =>
   el(id, {
      type: 'frame',
      width: 960,
      height: 540,
      slide: { order: 0 } as CanvasElementModel['slide'],
      ...over,
   });

const table = (id: string, x: number, y: number, over: Partial<TableModel> = {}): TableModel =>
   ({
      id,
      name: id,
      x,
      y,
      columns: [{ id: `${id}-c`, name: 'id', dataType: { name: 'INT' }, isPrimaryKey: true } as ColumnModel],
      ...over,
   }) as TableModel;

const rel = (id: string, a: string, b: string): RelationshipModel =>
   ({ id, sourceColumnId: `${a}-c`, targetColumnId: `${b}-c`, type: 'ONE_TO_MANY' }) as RelationshipModel;

const source = (over: Partial<PictureSource>): PictureSource => ({
   elements: [],
   tables: [],
   relationships: [],
   diagrams: [],
   lifelines: [],
   messages: [],
   ...over,
});

const ids = (rows: readonly { id: string }[]): string[] => rows.map((r) => r.id);

/** The tagged groups and connector paths of a picture, by id. */
function parts(svg: string): Map<string, string> {
   const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
   return new Map(
      [...doc.querySelectorAll('[data-eid], [data-tid], [data-rid]')].map((n) => [
         n.getAttribute('data-eid') ?? n.getAttribute('data-tid') ?? n.getAttribute('data-rid') ?? '',
         n.outerHTML,
      ])
   );
}

/** A frame's picture drawn from everything (as it used to be) and from what the index picks. */
function bothPictures(all: PictureSource, frame: CanvasElementModel) {
   const crop = { x: frame.x, y: frame.y, width: frame.width, height: frame.height, frameId: frame.id };
   const full = contentForFrame(
      frame.id,
      !!frame.slide,
      all.elements,
      all.tables,
      all.diagrams,
      all.lifelines,
      all.messages
   );
   const mine = new FramePictureIndex(all).contentFor(frame);
   return {
      full: buildDiagramSvg(full.tables, all.relationships, full.elements, full, crop).svg,
      mine: buildDiagramSvg(mine.tables, all.relationships, mine.elements, mine, { ...crop, trim: true }).svg,
   };
}

describe('FramePictureIndex', () => {
   it('leaves out free content away from the slide, and other slides', () => {
      const s = slide('s');
      const all = source({
         elements: [
            s,
            slide('other'),
            el('on', { x: 100, y: 100 }),
            el('far', { x: 5000, y: 5000 }),
            el('mine', { slideId: 's' }),
            el('theirs', { slideId: 'other' }),
         ],
      });
      expect(ids(new FramePictureIndex(all).contentFor(s).elements)).toEqual(['s', 'on', 'mine']);
   });

   it('keeps what the slide owns even when it is staged off the frame', () => {
      const s = slide('s');
      const all = source({ elements: [s, el('staged', { x: -4000, slideId: 's' })] });
      expect(ids(new FramePictureIndex(all).contentFor(s).elements)).toContain('staged');
   });

   it('keeps a rotated shape and a label that reach onto the slide from outside it', () => {
      const s = slide('s');
      const all = source({
         elements: [
            s,
            // Upright it ends 300px left of the slide; turned a quarter it crosses the edge.
            el('turned', { x: -420, y: 200, width: 120, height: 900, angle: Math.PI / 2 }),
            el('label', { type: 'line', x: -60, y: 0, points: [{ x: 0, y: 0 }, { x: 0, y: 400 }], text: 'a long line label' }),
         ],
      });
      expect(ids(new FramePictureIndex(all).contentFor(s).elements)).toEqual(['s', 'turned', 'label']);
   });

   it('keeps what a visible arrow is bound to, so it ends in the same place', () => {
      const s = slide('s');
      const far = el('far', { x: 3000, y: 200 });
      const arrow = el('arrow', {
         type: 'arrow',
         x: 100,
         y: 200,
         points: [
            { x: 0, y: 0 },
            { x: 2900, y: 0 },
         ],
         endBinding: { targetKind: 'element', targetId: 'far' } as CanvasElementModel['endBinding'],
      });
      const all = source({ elements: [s, far, arrow] });
      const { full, mine } = bothPictures(all, s);
      expect(parts(mine).get('arrow')).toBe(parts(full).get('arrow'));
   });

   it('draws a relationship line that crosses the slide between two tables outside it', () => {
      const s = slide('s');
      const all = source({
         elements: [s],
         tables: [table('left', -900, 200), table('right', 1500, 220), table('away', -900, 9000)],
         relationships: [rel('r', 'left', 'right')],
      });
      const { full, mine } = bothPictures(all, s);
      expect(parts(mine).get('r')).toBeDefined();
      expect(parts(mine).get('r')).toBe(parts(full).get('r'));
      // The tables themselves are off the slide.
      expect([...parts(mine).keys()]).toEqual(['r']);
   });

   it('draws everything on the slide exactly as when nothing is left out', () => {
      const s = slide('s');
      const all = source({
         elements: [
            s,
            el('box', { x: 40, y: 40, text: 'Hello' }),
            el('edge', { x: 930, y: 500 }),
            el('own', { x: 300, y: 300, slideId: 's', type: 'ellipse' }),
            ...Array.from({ length: 50 }, (_, i) => el(`off${i}`, { x: 4000 + i * 200, y: 4000 })),
         ],
         tables: [table('a', 100, 100), table('b', 600, 260), table('off', 100, 3000)],
         relationships: [rel('ab', 'a', 'b')],
      });
      const { full, mine } = bothPictures(all, s);
      const was = parts(full);
      const now = parts(mine);
      expect([...now.keys()].sort()).toEqual(['a', 'ab', 'b', 'box', 'edge', 'own']);
      for (const [id, markup] of now) expect(markup).toBe(was.get(id));
   });

   it('keeps a slide small however much is on the canvas around it', () => {
      const s = slide('s');
      const crowd = (n: number): PictureSource =>
         source({
            elements: [
               s,
               el('mine', { slideId: 's' }),
               ...Array.from({ length: n }, (_, i) => el(`e${i}`, { x: 3000 + (i % 40) * 150, y: i * 20 })),
            ],
            tables: Array.from({ length: n / 10 }, (_, i) => table(`t${i}`, 1200 + (i % 10) * 400, i * 60)),
         });
      const size = (n: number): number => bothPictures(crowd(n), s).mine.length;
      expect(size(1000)).toBe(size(10));
   });

   it('gives slides without tables of their own the same table list', () => {
      const a = slide('a');
      const b = slide('b');
      const index = new FramePictureIndex(source({ elements: [a, b], tables: [table('t', 10, 10)] }));
      expect(index.contentFor(a).tables).toBe(index.contentFor(b).tables);
   });

   it('shows a plain frame everything over it, and sequence diagrams only where they are', () => {
      const f = el('f', { type: 'frame', width: 500, height: 400 });
      const diagram = (id: string, originY: number): SequenceDiagramModel =>
         ({ id, originY, headerHeight: 40, rowSpacing: 40, zIndex: 0 }) as SequenceDiagramModel;
      const all = source({
         elements: [f, el('in', { x: 20, y: 20 }), el('out', { x: 2000 })],
         diagrams: [diagram('here', 100), diagram('there', 8000)],
         lifelines: [
            { id: 'l1', diagramId: 'here', x: 200, width: 120 },
            { id: 'l2', diagramId: 'there', x: 200, width: 120 },
         ] as unknown as PictureSource['lifelines'],
      });
      const mine = new FramePictureIndex(all).contentFor(f);
      expect(ids(mine.elements)).toEqual(['f', 'in']);
      expect(ids(mine.diagrams)).toEqual(['here']);
      expect(ids(mine.lifelines)).toEqual(['l1']);
   });
});
