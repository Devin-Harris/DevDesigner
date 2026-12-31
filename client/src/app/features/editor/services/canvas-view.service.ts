import { EditorToolService } from './editor-tool.service';
import { EditorViewportService } from './editor-viewport.service';
import { Injectable, computed, effect, inject, linkedSignal, untracked } from '@angular/core';
import {
   type CanvasElementModel,
   DEFAULT_THEME,
   type SequenceDiagramModel,
   type SlideTheme,
   type UpdateElementDto,
   isEmptyPlaceholder,
   layoutOf,
   masterOf,
   presentationOf,
} from '@devdesigner/shared';
import {
   type SlideView,
   boxToOuter,
   isPlainView,
   sameSlideView,
   slideView,
   slideViewTransform,
   slideZoomFloor,
   toInner,
} from '../helpers/slide-zoom.helper';
import { FontMetricsService } from './font-metrics.service';
import type { ShapeView } from '../models/shape-view.model';
import { ThemeService } from '../../../core/theme/theme.service';
import { perfCount } from '../../../core/telemetry/perf-counters';
import { sameItems, sameMap } from '../../../shared/helpers/equality';
import { ProjectStore, type SequenceLayoutSnapshot } from '../state/project/project.store';
import { slotFollower, slotStyle } from '../helpers/layout-placeholders';
import { ConnectorRouteCache, computeConnectors } from '../helpers/connectors.helper';
import { elementBox, sameBoxes, tableBox } from '../helpers/element-geometry.helper';
import { buildColumnLocations } from '../helpers/node-metrics.helper';
import { messageLabelBoxes } from '../helpers/message-box.helper';
import { ShapeViewCache } from '../helpers/render';
import { elbowPath } from '../helpers/svg-path.helper';
import type { Box, Rect } from '../models/geometry.model';
import { DEFAULT_ELEMENT_STROKE } from '../shared/constants/canvas.constants';
import type { SequenceStart } from '../models/sequence-start.model';
import {
   CULL_THRESHOLD,
   HEAVY_MARK,
   type CanvasViewHost,
   type SlideLayer,
   type SlideLayerParts,
   boxesOverlap,
   cullArea,
   drawnDiagramBox,
   shapeChunks,
} from './canvas-view.helpers';
import { CanvasViewMinimap } from './canvas-view-minimap';
import { CanvasViewShapes } from './canvas-view-shapes';

/**
 * What the canvas draws, derived from the store and the viewport: the items shown (focus mode,
 * stacked slides, zoomed slide blocks), shape views, connectors, layers, outlines and the minimap
 * footprint. Selection overlays, export and smart guides read the full (unculled) lists.
 */
@Injectable()
export class CanvasViewService {
   /** Methods moved to canvas-view-shapes.ts. */
   private readonly canvasViewShapes = new CanvasViewShapes(this);
   /** Methods moved to canvas-view-minimap.ts. */
   private readonly canvasViewMinimap = new CanvasViewMinimap(this);

   readonly store = inject(ProjectStore);
   private readonly viewport = inject(EditorViewportService);
   readonly tools = inject(EditorToolService);
   readonly theme = inject(ThemeService);
   readonly fontMetrics = inject(FontMetricsService);
   host!: CanvasViewHost;

   connect(host: CanvasViewHost): void {
      this.host = host;
   }

   /** The slide being shown/edited; it is the only slide on the canvas. */
   readonly activeSlideId = this.store.activeSlideId;

   /** What the canvas leaves out because it belongs to another (stacked) slide. */
   readonly focusHidden = this.store.hiddenBySlides;

   /**
    * The elements on the canvas right now (not collapsed away with another slide),
    * bottom first. Computed once per change instead of per pointer event (perf
    * round 2, PR-13). Shared: callers must not mutate it (use `shownElementsTopFirst`).
    */
   readonly shownElements = computed((): readonly CanvasElementModel[] => {
      const hide = this.focusHidden();
      const locked = this.store.layoutItemIds();
      return this.store.elements().filter((e) => !hide?.elementIds.has(e.id) && !locked.has(e.id));
   });

   /** `shownElements` topmost first, for hit tests. */
   readonly shownElementsTopFirst = computed(() => [...this.shownElements()].reverse());

   /** Tables that are on the canvas right now (focus mode collapses other slides' tables). */
   readonly visibleTables = computed(() => {
      const hide = this.focusHidden();
      const tables = this.store.tables();
      return hide ? tables.filter((t) => !hide.tableIds.has(t.id)) : tables;
   });

   /** Sequence diagrams hidden by focus mode. */
   readonly hiddenDiagramIds = computed<ReadonlySet<string> | null>(() => this.focusHidden()?.diagramIds ?? null);

   /**
    * Slides zoomed out inside their block (Ctrl + scroll over a shown slide). Their frame
    * and items are drawn in a layer of their own, scaled about the frame's centre and
    * clipped to the block, so the staging room around the frame shows.
    */
   readonly slideViews = computed<SlideView[]>(
      () => {
         // Every shown slide is drawn through its block, also at scale 1: the block is a
         // window onto the slide, so items staged outside the frame only show zoomed out.
         const zoom = this.store.slideZoom();
         const pan = this.store.slidePan();
         const frames = this.store.slideFrames();
         return [...this.store.shownByPresentation()].flatMap(([name, id]) => {
            const frame = frames.find((f) => f.id === id);
            return frame ? [slideView(frame, name, zoom[name] ?? 1, pan[name], this.slideFloor(frame))] : [];
         });
      },
      // Editing what is on a slide rarely changes how the slide itself is drawn; without this
      // every keystroke and drag frame would redo each list derived from the views.
      { equal: (a, b) => a.length === b.length && a.every((v, i) => sameSlideView(v, b[i])) }
   );

   /** The boxes of what each slide owns, by slide. */
   private readonly ownedBoxes = computed(() => {
      const out = new Map<string, Readonly<Box>[]>();
      const add = (slideId: string, box: Readonly<Box>): void => {
         const list = out.get(slideId);
         if (list) list.push(box);
         else out.set(slideId, [box]);
      };
      for (const e of this.store.elements()) if (e.slideId && e.type !== 'frame') add(e.slideId, elementBox(e));
      for (const t of this.store.tables()) if (t.slideId) add(t.slideId, tableBox(t));
      return out;
   });

   /** How far a slide may zoom out: further when its own content reaches past the usual limit. */
   slideFloor(frame: CanvasElementModel): number {
      return slideZoomFloor(frame, this.ownedBoxes().get(frame.id) ?? []);
   }

   /** Which zoomed slide view draws each item (frame + what the slide owns), by kind. */
   readonly zoomedItems = computed(() => this.findZoomedItems(), {
      equal: (a, b) =>
         sameMap(a.elements, b.elements) && sameMap(a.tables, b.tables) && sameMap(a.diagrams, b.diagrams),
   });

   private findZoomedItems(): {
      elements: Map<string, SlideView>;
      tables: Map<string, SlideView>;
      diagrams: Map<string, SlideView>;
   } {
      perfCount('zoomedItems');
      const views = new Map(this.slideViews().map((v) => [v.frameId, v]));
      const elements = new Map<string, SlideView>();
      const tables = new Map<string, SlideView>();
      const diagrams = new Map<string, SlideView>();
      // A shape being drawn inside a zoomed slide is drawn there before it is saved.
      const draft = this.tools.draft();
      const draftView = draft ? views.get(this.tools.drawSlideId() ?? '') : undefined;
      if (draft && draftView) elements.set(draft.id, draftView);
      if (views.size) {
         // A zoomed slide's layout and master items are drawn in its layer too, beneath its own.
         const frames = this.store.slideFrames();
         const layoutViews = new Map<string, SlideView>();
         for (const f of frames) {
            const v = views.get(f.id);
            if (!v) continue;
            for (const u of [layoutOf(f, frames), masterOf(f, frames)]) {
               if (u && !views.has(u.id) && !layoutViews.has(u.id)) layoutViews.set(u.id, v);
            }
         }
         const locked = this.store.layoutItemIds();
         for (const e of this.store.elements()) {
            // The frame joins its layer only zoomed out: at scale 1 its title strip and
            // handles sit on or past the block's edge, where the layer clips.
            const own = views.get(e.id);
            const v =
               own && !isPlainView(own)
                  ? own
                  : e.slideId
                    ? (views.get(e.slideId) ?? (locked.has(e.id) ? layoutViews.get(e.slideId) : undefined))
                    : undefined;
            if (v) elements.set(e.id, v);
         }
         for (const t of this.store.tables()) {
            const v = t.slideId ? views.get(t.slideId) : undefined;
            if (v) tables.set(t.id, v);
         }
         for (const d of this.store.sequenceDiagrams()) {
            const v = d.slideId ? views.get(d.slideId) : undefined;
            if (v) diagrams.set(d.id, v);
         }
      }
      return { elements, tables, diagrams };
   }

   /** The zoomed slide view an item is drawn in, if any. */
   viewOf(id: string): SlideView | undefined {
      const z = this.zoomedItems();
      return z.elements.get(id) ?? z.tables.get(id) ?? z.diagrams.get(id);
   }

   /**
    * Slide zoom an item is drawn at (1 on the plain canvas). The slide frame itself is
    * the block: moving it moves the whole presentation at canvas scale.
    */
   itemScale(id: string): number {
      const v = this.viewOf(id);
      return v && v.frameId !== id ? v.scale : 1;
   }

   /**
    * The viewport an item is effectively drawn through: the canvas viewport, composed
    * with its slide's zoom when it sits in a zoomed-out slide. For overlays placed in
    * screen px over an item (inline text / cell editors).
    */
   viewportFor(id: string): { x: number; y: number; zoom: number } {
      const v = this.store.viewport();
      const view = this.viewOf(id);
      if (!view) return v;
      return {
         x: v.x + (view.cx - view.fx * view.scale) * v.zoom,
         y: v.y + (view.cy - view.fy * view.scale) * v.zoom,
         zoom: v.zoom * view.scale,
      };
   }

   /** An item's box as drawn on the canvas (through its slide's zoom, if any). */
   drawnBox(id: string, box: Box): Box {
      const view = this.viewOf(id);
      return view ? boxToOuter(view, box) : box;
   }

   /**
    * A canvas rect as seen through a slide's block: clipped to the block and mapped into
    * the slide's coordinates; null when it misses the block (nothing there is visible).
    */
   rectThrough(view: SlideView, rect: Rect): Rect | null {
      const k = view.block;
      const x0 = Math.max(rect.minX, k.x0);
      const y0 = Math.max(rect.minY, k.y0);
      const x1 = Math.min(rect.maxX, k.x1);
      const y1 = Math.min(rect.maxY, k.y1);
      if (x0 > x1 || y0 > y1) return null;
      const p = toInner(view, { x: x0, y: y0 });
      const q = toInner(view, { x: x1, y: y1 });
      return { minX: p.x, minY: p.y, maxX: q.x, maxY: q.y };
   }

   /** Tables drawn on the canvas itself (not inside a zoomed slide). */
   /** Whether the canvas is big enough to draw only what is near the view. */
   private readonly culling = computed(
      () => this.store.elements().length + this.store.tables().length > CULL_THRESHOLD
   );

   /**
    * World area the canvas draws when culling: the view plus a margin. It only moves when
    * the view leaves it (or shrinks well inside it), so most pan frames keep the same lists.
    */
   private readonly cullRect = linkedSignal<Box | null, Box | null>({
      source: () => (this.culling() ? this.viewport.minimapView$() : null),
      computation: (view, previous) => {
         if (!view) return null;
         const prev = previous?.value;
         const w = view.x1 - view.x0;
         const h = view.y1 - view.y0;
         if (prev) {
            const inside = view.x0 >= prev.x0 && view.y0 >= prev.y0 && view.x1 <= prev.x1 && view.y1 <= prev.y1;
            const prevArea = (prev.x1 - prev.x0) * (prev.y1 - prev.y0);
            if (inside && w * h * 16 > prevArea) return prev;
         }
         return untracked(() => cullArea(view, (area) => this.itemsIn(area)));
      },
   });

   private itemsIn(area: Box): number {
      const els = this.store.elements().filter((e) => boxesOverlap(elementBox(e), area));
      return els.length + this.store.tables().filter((t) => boxesOverlap(tableBox(t), area)).length;
   }

   /** Items always drawn, wherever they are: the selection, the inline edit and the draft. */
   private readonly neverCulled = computed(
      () =>
         new Set<string>([
            ...this.store.selectedElementIds(),
            ...this.store.selectedTableIds(),
            ...this.store.selectedRelationshipIds(),
            this.host.editingTextId() ?? '',
            this.tools.draft()?.id ?? '',
         ])
   );

   private readonly elementById = computed(() => new Map(this.store.elements().map((e) => [e.id, e])));

   /** Tables drawn on the canvas itself (not inside a zoomed slide), near the view when culling. */
   readonly outerTables$ = computed(() => {
      const z = this.zoomedItems().tables;
      const all = this.visibleTables();
      const outer = z.size ? all.filter((t) => !z.has(t.id)) : all;
      const rect = this.cullRect();
      if (!rect) return outer;
      const keep = this.neverCulled();
      return outer.filter((t) => keep.has(t.id) || boxesOverlap(tableBox(t), rect));
   });

   readonly outerShapeViews$ = computed(
      () => {
         const z = this.zoomedItems().elements;
         const all = this.shapeViews();
         const outer = z.size ? all.filter((v) => !z.has(v.id)) : all;
         const rect = this.cullRect();
         if (!rect) return outer;
         const keep = this.neverCulled();
         const byId = this.elementById();
         return outer.filter((v) => {
            const e = byId.get(v.id);
            return !e || keep.has(v.id) || boxesOverlap(elementBox(e), rect);
         });
      },
      { equal: sameItems }
   );

   /** Relationship lines between two tables of the same zoomed slide are drawn inside it. */
   readonly zoomedConnectorIds = computed(() => {
      const out = new Map<string, SlideView>();
      const z = this.zoomedItems().tables;
      if (!z.size) return out;
      const tableOf = new Map<string, string>();
      for (const t of this.store.tables()) for (const c of t.columns) tableOf.set(c.id, t.id);
      for (const r of this.store.relationships()) {
         const a = z.get(tableOf.get(r.sourceColumnId) ?? '');
         const b = z.get(tableOf.get(r.targetColumnId) ?? '');
         if (a && a === b) out.set(r.id, a);
      }
      return out;
   });

   readonly outerConnectors$ = computed(() => {
      const z = this.zoomedConnectorIds();
      const all = this.displayConnectors();
      const outer = z.size ? all.filter((c) => !z.has(c.id)) : all;
      const rect = this.cullRect();
      if (!rect) return outer;
      const keep = this.neverCulled();
      return outer.filter((c) => {
         if (keep.has(c.id)) return true;
         const pts = c.routePoints.length
            ? c.routePoints
            : [
                 { x: c.ax, y: c.ay },
                 { x: c.bx, y: c.by },
              ];
         const xs = pts.map((p) => p.x);
         const ys = pts.map((p) => p.y);
         return boxesOverlap(
            { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) },
            rect
         );
      });
   });

   readonly outerHiddenDiagramIds$ = computed<ReadonlySet<string> | null>(() => {
      const z = this.zoomedItems().diagrams;
      const hidden = this.hiddenDiagramIds();
      return z.size ? new Set([...(hidden ?? []), ...z.keys()]) : hidden;
   });

   /** Everything each zoomed slide view draws, for its own set of layers. */
   readonly slideViewLayers$ = computed(() => {
      perfCount('slideViewLayers');
      const z = this.zoomedItems();
      const conn = this.zoomedConnectorIds();
      const shapes = this.shapeViews();
      const tables = this.visibleTables();
      const connectors = this.displayConnectors();
      const hidden = this.hiddenDiagramIds();
      const diagrams = this.store.sequenceDiagrams();
      const shapesOf = new Map<SlideView, ShapeView[]>();
      for (const s of shapes) {
         const v = z.elements.get(s.id);
         if (!v) continue;
         const list = shapesOf.get(v);
         if (list) list.push(s);
         else shapesOf.set(v, [s]);
      }
      const last = this.lastSlideLayers;
      this.lastSlideLayers = new Map();
      return this.slideViews().map((v) => {
         const parts = {
            shapes: shapesOf.get(v) ?? [],
            tables: tables.filter((t) => z.tables.get(t.id) === v),
            connectors: connectors.filter((c) => conn.get(c.id) === v),
            hiddenDiagrams: diagrams.filter((d) => z.diagrams.get(d.id) !== v || hidden?.has(d.id)).map((d) => d.id),
         };
         // A slide nothing changed on keeps its layer object, so its components are left alone.
         const was = last.get(v);
         const layer =
            was &&
            sameItems(was.parts.shapes, parts.shapes) &&
            sameItems(was.parts.tables, parts.tables) &&
            sameItems(was.parts.connectors, parts.connectors) &&
            sameItems(was.parts.hiddenDiagrams, parts.hiddenDiagrams)
               ? was
               : { parts, out: this.slideLayer(v, parts) };
         this.lastSlideLayers.set(v, layer);
         return layer.out;
      });
   });

   private lastSlideLayers = new Map<SlideView, { parts: SlideLayerParts; out: SlideLayer }>();

   private slideLayer(v: SlideView, parts: SlideLayerParts): SlideLayer {
      return {
         view: v,
         transform: slideViewTransform(v),
         left: v.block.x0,
         top: v.block.y0,
         width: v.block.x1 - v.block.x0,
         height: v.block.y1 - v.block.y0,
         shapes: parts.shapes,
         tables: parts.tables,
         connectors: parts.connectors,
         hiddenDiagramIds: new Set(parts.hiddenDiagrams),
         toWorld: (clientX: number, clientY: number) => toInner(v, this.viewport.toWorldRaw(clientX, clientY)),
      };
   }

   readonly columnLocations = computed(() => buildColumnLocations(this.store.tables()));

   /** Frame boxes (connectors stay inside a shared frame); unchanged unless a frame moves or resizes. */
   private readonly frameBoxes = computed(
      () =>
         this.store
            .elements()
            .filter((e) => e.type === 'frame')
            .map(elementBox),
      { equal: sameBoxes }
   );

   readonly connectors = computed(() =>
      computeConnectors(
         this.visibleTables(),
         this.store.relationships(),
         new Set(this.store.selectedRelationshipIds()),
         this.frameBoxes(),
         this.connectorRoutes
      )
   );

   /** Routes of relationships nothing moved around since the last pass (see computeConnectors). */
   private readonly connectorRoutes = new ConnectorRouteCache();

   /** World boxes of sequence message labels: anchor targets for lines/arrows. */
   readonly messageBoxes = computed(() =>
      messageLabelBoxes(this.store.sequenceDiagrams(), this.store.lifelines(), this.store.sequenceMessages())
   );

   /**
    * Stacking of sequence diagrams against drawing elements. A diagram with a
    * zIndex at or below the topmost element sits among the content shapes (the
    * content layer is split into slices around each such diagram); one above
    * every element also clears the table nodes. Table nodes stay at z 400;
    * elements flagged `aboveTables` draw in their own slice at z 401.
    */
   readonly diagramLayers$ = computed(() => this.stackDiagrams(), {
      equal: (a, b) => a.segments === b.segments && sameMap(a.z, b.z) && sameMap(a.segmentOf, b.segmentOf),
   });

   private stackDiagrams(): { z: Map<string, number>; segmentOf: Map<string, number>; segments: number } {
      const els = this.store.elements().filter((e) => e.type !== 'frame');
      const maxZ = els.reduce((m, e) => Math.max(m, e.zIndex), -Infinity);
      const sorted = [...this.store.sequenceDiagrams()].sort((a, b) => a.zIndex - b.zIndex);
      const among = sorted.filter((d) => d.zIndex <= maxZ);
      const z = new Map<string, number>();
      among.forEach((d, i) => z.set(d.id, 11 + 2 * i));
      // 401 is the above-tables content slice (elements brought in front of the ERD).
      sorted.filter((d) => d.zIndex > maxZ).forEach((d, i) => z.set(d.id, 402 + i));
      const segmentOf = new Map<string, number>();
      // A shown slide's layout items sit beneath everything on it.
      const locked = this.store.layoutItemIds();
      for (const e of els) {
         if (locked.has(e.id)) {
            segmentOf.set(e.id, 0);
            continue;
         }
         if (e.aboveTables) {
            segmentOf.set(e.id, among.length + 1);
            continue;
         }
         let s = 0;
         while (s < among.length && among[s].zIndex < e.zIndex) s++;
         segmentOf.set(e.id, s);
      }
      return { z, segmentOf, segments: among.length + 1 };
   }

   /** One content-layer slice per gap between diagrams (a single one without diagrams). */
   readonly contentSegments$ = computed(() => {
      const { segmentOf, segments } = this.diagramLayers$();
      // One extra slice above the table nodes for elements flagged `aboveTables`.
      return Array.from({ length: segments + 1 }, (_, index) => ({
         index,
         z: index === segments ? 401 : 10 + 2 * index,
         // Anything unknown (the in-progress draft) is newest, so it draws on top.
         accept: (id: string): boolean => (segmentOf.get(id) ?? segments - 1) === index,
      }));
   });

   /** Every drawn element bottom first, heavy ones (code, grid tables) marked. */
   private readonly shapeOrder = computed(
      () => this.shapeViews().map((v) => (v.code || v.grid ? HEAVY_MARK + v.id : v.id)),
      { equal: sameItems }
   );

   /**
    * Which run of neighbours each element is drawn with (see ShapeChunkComponent). Worked out
    * over all elements, not the ones in view, so panning never moves one to another run.
    */
   readonly shapeChunks$ = computed(() => shapeChunks(this.shapeOrder()));

   /** Unchanged elements keep their render view between rebuilds (see buildShapeViews). */
   readonly shapeViewCache = new ShapeViewCache();

   readonly dimmedViews = new WeakMap<ShapeView, ShapeView>();

   readonly lockedViews = new WeakMap<ShapeView, ShapeView>();

   /** Resolved canvas background + text color for the render-time contrast guard. */
   readonly themeColors = computed(
      (): { canvasBg: string; text: string; surface: string } | undefined => {
         // Re-read the tokens only when the theme flips, not on every shape rebuild.
         this.theme.themeChanged$();
         try {
            const styles = getComputedStyle(this.viewport.canvasRef().nativeElement);
            const canvasBg = styles.getPropertyValue('--dd-canvas-bg').trim();
            const text = styles.getPropertyValue('--dd-text').trim();
            const surface = styles.getPropertyValue('--dd-surface').trim();
            return canvasBg && text ? { canvasBg, text, surface } : undefined;
         } catch {
            return undefined;
         }
      },
      { equal: (a, b) => a?.canvasBg === b?.canvasBg && a?.text === b?.text && a?.surface === b?.surface }
   );

   /** The shapes layer is interactive only in select mode (drawing passes through it). */
   /** Two or more independently movable units (a whole group counts as one). */
   readonly alignUnitCount = computed(() => {
      const byItem = this.store.groupByItem();
      const entered = this.store.enteredGroupId();
      const ids = [
         ...this.store.selectedTableIds(),
         ...this.store.selectedElementIds(),
         ...this.store.selectedDiagramIds(),
      ];
      const units = new Set(
         ids.map((id) => {
            const g = byItem.get(id);
            return g && g !== entered ? g : id;
         })
      );
      return units.size;
   });

   /** Screen-space placement + value for the inline text editor overlay. */
   /**
    * Empty placeholder copies, drawn as their layout slot: its size, style and text (the
    * prompt), at the copy's own spot. `patch` is the slot look to store when typed into.
    */
   readonly emptyCopyLooks = computed(() => {
      const elements = this.store.elements();
      const out = new Map<string, { el: CanvasElementModel; patch: UpdateElementDto }>();
      if (!elements.some((e) => e.placeholder?.of)) return out;
      const byId = new Map(elements.map((e) => [e.id, e] as const));
      for (const e of elements) {
         const slot = e.placeholder?.of ? byId.get(e.placeholder.of) : undefined;
         if (!slot || !isEmptyPlaceholder(e)) continue;
         let look = this.copyLooks.get(e);
         if (look?.slot !== slot) {
            const patch = slotStyle(slot);
            const el = { ...e, ...(patch as Partial<CanvasElementModel>), text: slot.text, runs: slot.runs };
            this.copyLooks.set(e, (look = { slot, el, patch }));
         }
         out.set(e.id, look);
      }
      return out;
   });

   /** Each empty copy's look, kept while the copy and its slot stay the same. */
   private readonly copyLooks = new WeakMap<
      CanvasElementModel,
      { slot: CanvasElementModel; el: CanvasElementModel; patch: UpdateElementDto }
   >();

   /** Slide placeholders nobody changed follow their layout slot when it moves or restyles. */
   private readonly followSlots = (() => {
      const follow = slotFollower(this.store);
      return effect(() => {
         this.store.elements();
         untracked(follow);
      });
   })();

   /**
    * Layout / master frames drawn under a shown frame -> how far that frame sits from
    * them (non-zero only while a moved slide's stack has not caught up yet).
    */
   readonly inheritedOffsets = computed(() => {
      const frames = this.store.slideFrames();
      const shown = this.store.shownSlideIds();
      const out = new Map<string, { dx: number; dy: number }>();
      for (const f of frames) {
         if (!shown.has(f.id)) continue;
         for (const u of [layoutOf(f, frames), masterOf(f, frames)]) {
            if (u && !shown.has(u.id) && (u.x !== f.x || u.y !== f.y)) out.set(u.id, { dx: f.x - u.x, dy: f.y - u.y });
         }
      }
      return out;
   });

   /** Shown slides/layouts without a background of their own take their layout's, else the master's. */
   readonly layoutFills = computed(() => {
      const frames = this.store.slideFrames();
      const shown = this.store.shownSlideIds();
      const out = new Map<string, Pick<CanvasElementModel, 'fillStyle' | 'backgroundColor'>>();
      const filled = (u: CanvasElementModel | undefined) => (u && u.fillStyle !== 'none' ? u : undefined);
      for (const f of frames) {
         const l =
            shown.has(f.id) && f.fillStyle === 'none'
               ? (filled(layoutOf(f, frames)) ?? filled(masterOf(f, frames)))
               : undefined;
         if (l) {
            out.set(f.id, { fillStyle: l.fillStyle, backgroundColor: l.backgroundColor });
         }
      }
      return out;
   });

   /** The deck theme an element's tokens resolve against (its presentation's, else the default). */
   deckThemeOf(el: Pick<CanvasElementModel, 'id' | 'type' | 'slideId'>): SlideTheme {
      const f =
         el.type === 'frame'
            ? this.store.slideFrames().find((x) => x.id === el.id)
            : this.store.slideFrames().find((x) => x.id === el.slideId);
      return (f && this.store.presentationThemes().get(presentationOf(f))) || DEFAULT_THEME;
   }

   /**
    * Connectors as rendered. While re-pointing an endpoint, the affected line's
    * own end follows the cursor (so the line moves in place) instead of showing a
    * separate temporary line.
    */
   readonly displayConnectors = computed(() => {
      const base = this.connectors();
      const relink = this.host.relinkPreview();
      if (!relink) {
         return base;
      }
      const cursor = relink.cursor;
      return base.map((c) => {
         if (c.id !== relink.relationshipId) {
            return c;
         }
         const fixed = relink.which === 'source' ? { x: c.bx, y: c.by } : { x: c.ax, y: c.ay };
         return {
            ...c,
            d: elbowPath(fixed, cursor),
            ax: relink.which === 'source' ? cursor.x : c.ax,
            ay: relink.which === 'source' ? cursor.y : c.ay,
            bx: relink.which === 'target' ? cursor.x : c.bx,
            by: relink.which === 'target' ? cursor.y : c.by,
            routePoints: [fixed, cursor],
            segments: [],
         };
      });
   });

   // --- drawing new elements ---

   /** Default stroke color for new elements: the theme's text color, so it reads on either theme. */
   defaultStroke(): string {
      try {
         const c = getComputedStyle(this.viewport.canvasRef().nativeElement).getPropertyValue('--dd-text').trim();
         return c || DEFAULT_ELEMENT_STROKE;
      } catch {
         return DEFAULT_ELEMENT_STROKE;
      }
   }

   /** Read a theme CSS custom property from the canvas, or null if unavailable. */
   themeVar(name: string): string | null {
      try {
         return getComputedStyle(this.viewport.canvasRef().nativeElement).getPropertyValue(name).trim() || null;
      } catch {
         return null;
      }
   }

   /** A sequence diagram's bounding box as drawn (header, spines and padding). */
   diagramBox(d: SequenceDiagramModel): Rect | null {
      return drawnDiagramBox(d, this.store.lifelines(), this.store.sequenceMessages());
   }

   /** A sequence diagram's current layout, captured so it can be shifted rigidly. */
   sequenceStart(diagramId: string): SequenceStart | null {
      const d = this.store.sequenceDiagrams().find((x) => x.id === diagramId);
      if (!d) {
         return null;
      }
      const hb = d.originY + d.headerHeight;
      const rowOf = (y: number): number => Math.max(1, Math.round((y - hb) / d.rowSpacing));
      return {
         xs: new Map(
            this.store
               .lifelines()
               .filter((l) => l.diagramId === diagramId)
               .map((l) => [l.id, l.x])
         ),
         originY: d.originY,
         rows: new Map(
            this.store
               .sequenceMessages()
               .filter((m) => m.diagramId === diagramId)
               .map((m) => [m.id, rowOf(m.y)])
         ),
      };
   }

   layoutSnapshot(diagramId: string): SequenceLayoutSnapshot {
      const cfg = this.store.sequenceDiagrams().find((x) => x.id === diagramId);
      return {
         lifelineXs: new Map(
            this.store
               .lifelines()
               .filter((l) => l.diagramId === diagramId)
               .map((l) => [l.id, l.x])
         ),
         messageYs: new Map(
            this.store
               .sequenceMessages()
               .filter((m) => m.diagramId === diagramId)
               .map((m) => [m.id, m.y])
         ),
         originY: cfg?.originY ?? 0,
         rowSpacing: cfg?.rowSpacing ?? 48,
      };
   }

   // ---- delegates to canvas-view-shapes.ts ----
   get shapeViews() {
      return this.canvasViewShapes.shapeViews;
   }
   get groupOutlines$() {
      return this.canvasViewShapes.groupOutlines$;
   }

   // ---- delegates to canvas-view-minimap.ts ----
   get minimapItems$() {
      return this.canvasViewMinimap.items$;
   }
}
export { CULL_THRESHOLD } from './canvas-view.helpers';
export type { RelinkPreview, CanvasViewHost } from './canvas-view.helpers';
