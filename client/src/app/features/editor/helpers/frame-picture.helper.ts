import type {
   CanvasElementModel,
   LifelineModel,
   RelationshipModel,
   SequenceDiagramModel,
   SequenceMessageModel,
   TableModel,
} from '@devdesigner/shared';
import type { Box } from '../models/geometry.model';
import { elementBox, isPathElement, tableBox } from './element-geometry.helper';
import { contentForFrame, sequenceDiagramBox } from './frame-contents.helper';

/** The open project's rows a frame's picture can be drawn from. */
export interface PictureSource {
   elements: readonly CanvasElementModel[];
   tables: readonly TableModel[];
   relationships: readonly RelationshipModel[];
   diagrams: readonly SequenceDiagramModel[];
   lifelines: readonly LifelineModel[];
   messages: readonly SequenceMessageModel[];
}

/** What a frame's picture is drawn from. */
export interface PictureContent {
   elements: CanvasElementModel[];
   tables: readonly TableModel[];
   diagrams: SequenceDiagramModel[];
   lifelines: LifelineModel[];
   messages: SequenceMessageModel[];
}

/** Room for a sequence diagram's labels and arrowheads past its box. */
const SEQUENCE_REACH = 200;
/**
 * A relationship can be drawn this far outside the box around its two tables (it steps
 * around tables in its way), and tables this close to it can bend it.
 */
const ROUTE_REACH = 1500;

const NO_TABLES: readonly TableModel[] = [];

export function boxesOverlap(a: Box, b: Box): boolean {
   return a.x1 > b.x0 && a.x0 < b.x1 && a.y1 > b.y0 && a.y0 < b.y1;
}

const grown = (b: Box, by: number): Box => ({ x0: b.x0 - by, y0: b.y0 - by, x1: b.x1 + by, y1: b.y1 + by });

const union = (a: Box, b: Box): Box => ({
   x0: Math.min(a.x0, b.x0),
   y0: Math.min(a.y0, b.y0),
   x1: Math.max(a.x1, b.x1),
   y1: Math.max(a.y1, b.y1),
});

/** Types whose `text` is clipped to their box, or is not text to draw (a grid's JSON, a live frame's URL). */
const CONTAINED: ReadonlySet<string> = new Set(['code', 'grid', 'embed', 'image', 'frame']);

/**
 * A box around everything an element can paint: its outline, arrowheads, rotation and text
 * running past its edges. Deliberately generous (it only decides what may be left out).
 */
export function paintedBox(e: CanvasElementModel): Box {
   const path = isPathElement(e.type);
   // Text is not measured here: its line boxes already cover its glyphs.
   let box = path ? elementBox(e) : { x0: e.x, y0: e.y, x1: e.x + e.width, y1: e.y + e.height };
   let pad = 24 + (e.strokeWidth ?? 0) * 8;
   const text = CONTAINED.has(e.type) ? '' : (e.text ?? '');
   if (text) {
      const size = e.fontSize ?? 24;
      const lines = text.split('\n');
      const longest = Math.max(...lines.map((l) => l.length)) * size * 0.8;
      if (path) {
         pad += longest / 2 + size * 2;
      } else {
         const room = Math.max(size, e.width - 24);
         const rows = lines.reduce((n, l) => n + 1 + Math.floor((l.length * size * 0.8) / room), 0);
         pad += size + Math.max(0, rows * size * 1.6 * (e.lineHeight ?? 1) - e.height);
      }
   }
   if (e.angle) {
      const cx = (box.x0 + box.x1) / 2;
      const cy = (box.y0 + box.y1) / 2;
      const r = Math.hypot(box.x1 - box.x0, box.y1 - box.y0) / 2;
      box = { x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r };
   }
   return grown(box, pad);
}

function grouped<T>(rows: readonly T[], keyOf: (row: T) => string | undefined): Map<string, T[]> {
   const out = new Map<string, T[]>();
   for (const row of rows) {
      const key = keyOf(row) ?? '';
      const list = out.get(key);
      if (list) list.push(row);
      else out.set(key, [row]);
   }
   return out;
}

/**
 * The table lists worked out from one version of a project's tables. Relationship lines are
 * routed once per list (see `sharedConnectors`), so every index built from the same tables has
 * to hand out the same arrays: thumbnails are drawn a few at a time, each batch with an index of
 * its own, and used to route every line of the project again for each batch.
 */
interface TableLists {
   bySlide: Map<string, TableModel[]>;
   /** Per slide with tables of its own: those plus the ones on no slide. */
   withOwn: Map<string, readonly TableModel[]>;
}

const tableLists = new WeakMap<readonly TableModel[], TableLists>();

function tableListsOf(tables: readonly TableModel[]): TableLists {
   let lists = tableLists.get(tables);
   if (!lists) tableLists.set(tables, (lists = { bySlide: grouped(tables, (t) => t.slideId), withOwn: new Map() }));
   return lists;
}

/**
 * Finds what belongs in the pictures of many frames of one project (thumbnails, slides
 * being presented, exports) without going over the whole canvas for each of them.
 *
 * A slide's picture is drawn from what the slide (with its layout and master) owns, plus
 * whatever on no slide overlaps it. Everything else on the canvas would only be cropped
 * away, and drawing it anyway made each picture as heavy as the whole project. Rows that
 * are off the frame but shape something on it stay: what a visible arrow is bound to, and
 * the tables that relationship lines near the frame join or step around.
 *
 * Build one per render pass; the rows it was given must not change underneath it.
 */
export class FramePictureIndex {
   /** Every frame of the project (slides, layouts, masters and plain frames). */
   readonly frames: readonly CanvasElementModel[];
   private readonly byId = new Map<string, CanvasElementModel>();
   private readonly order = new Map<CanvasElementModel, number>();
   /** Elements by the slide they are on ('' = none); frames that are on no slide are left out. */
   private readonly bySlide: Map<string, CanvasElementModel[]>;
   private readonly tables: TableLists;
   private readonly diagramsBySlide: Map<string, SequenceDiagramModel[]>;
   private readonly lifelinesOf: Map<string, LifelineModel[]>;
   private readonly messagesOf: Map<string, SequenceMessageModel[]>;
   private readonly freeNear = new Map<string, CanvasElementModel[]>();
   private readonly tablesNear = new Map<string, readonly TableModel[] | null>();
   private readonly painted = new Map<string, Box>();
   private readonly diagramBoxes = new Map<string, Box | null>();
   private tableOfColumn: Map<string, TableModel> | null = null;
   private tableById: Map<string, TableModel> | null = null;

   constructor(private readonly all: PictureSource) {
      all.elements.forEach((e, i) => {
         this.byId.set(e.id, e);
         this.order.set(e, i);
      });
      this.frames = all.elements.filter((e) => e.type === 'frame');
      this.bySlide = grouped(
         all.elements.filter((e) => e.type !== 'frame' || !!e.slideId),
         (e) => e.slideId
      );
      this.tables = tableListsOf(all.tables);
      this.diagramsBySlide = grouped(all.diagrams, (d) => d.slideId);
      this.lifelinesOf = grouped(all.lifelines, (l) => l.diagramId);
      this.messagesOf = grouped(all.messages, (m) => m.diagramId);
   }

   element(id: string): CanvasElementModel | undefined {
      return this.byId.get(id);
   }

   /** The elements a slide owns. */
   ownedBy(slideId: string): readonly CanvasElementModel[] {
      return this.bySlide.get(slideId) ?? [];
   }

   /** `contentForFrame`, limited to what can show up in the frame's picture. */
   contentFor(frame: CanvasElementModel, layoutId?: string, masterId?: string): PictureContent {
      const area: Box = { x0: frame.x, y0: frame.y, x1: frame.x + frame.width, y1: frame.y + frame.height };
      const areaKey = `${area.x0},${area.y0},${area.x1},${area.y1}`;
      const isSlide = !!frame.slide;
      const under = isSlide ? [frame.id, layoutId, masterId].filter((id): id is string => !!id) : [];

      const elements = new Set<CanvasElementModel>(isSlide ? this.freeOn(area, areaKey) : this.anyOn(area));
      for (const id of under) for (const e of this.bySlide.get(id) ?? []) elements.add(e);

      // What visible arrows are bound to decides where they end.
      const takes = (row: { slideId?: string } | undefined): boolean =>
         !!row && (!isSlide || !row.slideId || row.slideId === frame.id);
      const boundTables = new Set<string>();
      const boundMessages = new Set<string>();
      for (const e of [...elements]) {
         for (const binding of [e.startBinding, e.endBinding]) {
            if (!binding) continue;
            if (binding.targetKind === 'table') boundTables.add(binding.targetId);
            else if (binding.targetKind === 'message') boundMessages.add(binding.targetId);
            else {
               const target = this.byId.get(binding.targetId);
               if (target && takes(target)) elements.add(target);
            }
         }
      }

      const tables = this.tablesFor(frame, area, areaKey, boundTables);
      // Relationship lines keep inside a frame that holds both their tables, so the frames
      // matter as soon as there may be lines; otherwise only the slide's own do.
      const frames = tables.length ? this.frames : [frame.id, ...under].map((id) => this.byId.get(id));
      for (const f of frames) if (f) elements.add(f);

      const diagrams = this.all.diagrams.filter(
         (d) =>
            takes(d) &&
            ((isSlide && d.slideId === frame.id) ||
               this.diagramOn(d, area) ||
               (boundMessages.size > 0 && (this.messagesOf.get(d.id) ?? []).some((m) => boundMessages.has(m.id))))
      );
      const content = contentForFrame(
         frame.id,
         isSlide,
         [...elements].sort((a, b) => this.order.get(a)! - this.order.get(b)!),
         [],
         diagrams,
         diagrams.flatMap((d) => this.lifelinesOf.get(d.id) ?? []),
         diagrams.flatMap((d) => this.messagesOf.get(d.id) ?? []),
         layoutId,
         masterId
      );
      return { ...content, tables };
   }

   /** Elements on no slide that can be seen within `area` (the same for every slide of a deck). */
   private freeOn(area: Box, areaKey: string): readonly CanvasElementModel[] {
      let near = this.freeNear.get(areaKey);
      if (!near) {
         near = (this.bySlide.get('') ?? []).filter((e) => this.seen(e, area));
         this.freeNear.set(areaKey, near);
      }
      return near;
   }

   /** Any element that can be seen within `area`: what a plain frame shows, whatever slide it is on. */
   private anyOn(area: Box): CanvasElementModel[] {
      // What a clipping or scrolling frame on a slide holds is drawn inside that frame,
      // wherever the item itself is.
      const clipping = new Set(this.frames.filter((f) => f.slideId && !f.slide).map((f) => f.slideId));
      return this.all.elements.filter((e) => (e.slideId && clipping.has(e.slideId)) || this.seen(e, area));
   }

   private seen(e: CanvasElementModel, area: Box): boolean {
      let box = this.paintedBoxOf(e);
      // A bound line is drawn between what it joins now, not where it was last saved.
      for (const binding of [e.startBinding, e.endBinding]) {
         const target = binding && binding.targetKind !== 'table' ? this.byId.get(binding.targetId) : undefined;
         const table = binding?.targetKind === 'table' ? this.table(binding.targetId) : undefined;
         if (target) box = union(box, this.paintedBoxOf(target));
         if (table) box = union(box, grown(tableBox(table), 40));
      }
      return boxesOverlap(box, area);
   }

   private paintedBoxOf(e: CanvasElementModel): Box {
      let box = this.painted.get(e.id);
      if (!box) this.painted.set(e.id, (box = paintedBox(e)));
      return box;
   }

   private diagramOn(d: SequenceDiagramModel, area: Box): boolean {
      let box = this.diagramBoxes.get(d.id);
      if (box === undefined) {
         box = sequenceDiagramBox(d, this.lifelinesOf.get(d.id) ?? [], this.messagesOf.get(d.id) ?? []);
         this.diagramBoxes.set(d.id, box);
      }
      return !!box && boxesOverlap(grown(box, SEQUENCE_REACH), area);
   }

   private table(id: string): TableModel | undefined {
      this.tableById ??= new Map(this.all.tables.map((t) => [t.id, t]));
      return this.tableById.get(id);
   }

   /**
    * The tables a frame's picture needs: all it may show as soon as any table or
    * relationship line comes near it (lines are routed around every table in their way, so
    * leaving some out would redraw them), otherwise only its own and those arrows end at.
    */
   private tablesFor(
      frame: CanvasElementModel,
      area: Box,
      areaKey: string,
      bound: ReadonlySet<string>
   ): readonly TableModel[] {
      if (!this.all.tables.length) return NO_TABLES;
      const own = frame.slide ? (this.tables.bySlide.get(frame.id) ?? NO_TABLES) : NO_TABLES;
      // Slides without tables of their own share one answer (and one array, which lets the
      // connector routes be worked out once for all of them).
      const key = `${frame.slide ? 'slide' : 'any'}|${own.length ? frame.id : ''}|${areaKey}`;
      let near = this.tablesNear.get(key);
      if (near === undefined) {
         const mayShow = !frame.slide
            ? this.all.tables
            : own.length
              ? this.withOwn(frame.id)
              : (this.tables.bySlide.get('') ?? NO_TABLES);
         near = this.reaches(mayShow, own, area) ? mayShow : null;
         this.tablesNear.set(key, near);
      }
      if (near) return near;
      if (!bound.size) return own;
      return this.all.tables.filter(
         (t) => own.includes(t) || (bound.has(t.id) && (!frame.slide || !t.slideId || t.slideId === frame.id))
      );
   }

   private withOwn(slideId: string): readonly TableModel[] {
      let list = this.tables.withOwn.get(slideId);
      if (!list) {
         list = this.all.tables.filter((t) => !t.slideId || t.slideId === slideId);
         this.tables.withOwn.set(slideId, list);
      }
      return list;
   }

   /** Whether any of `tables` other than `own`, or a relationship line to one, comes near `area`. */
   private reaches(tables: readonly TableModel[], own: readonly TableModel[], area: Box): boolean {
      const near = grown(area, ROUTE_REACH);
      const mine = new Set(own);
      if (tables.some((t) => !mine.has(t) && boxesOverlap(tableBox(t), near))) return true;
      this.tableOfColumn ??= new Map(this.all.tables.flatMap((t) => t.columns.map((c) => [c.id, t] as const)));
      const shown = new Set(tables);
      return this.all.relationships.some((r) => {
         const a = this.tableOfColumn!.get(r.sourceColumnId);
         const b = this.tableOfColumn!.get(r.targetColumnId);
         if (!a || !b || !shown.has(a) || !shown.has(b) || (mine.has(a) && mine.has(b))) return false;
         let box = union(tableBox(a), tableBox(b));
         for (const p of r.waypoints ?? []) box = union(box, { x0: p.x, y0: p.y, x1: p.x, y1: p.y });
         return boxesOverlap(box, near);
      });
   }
}
