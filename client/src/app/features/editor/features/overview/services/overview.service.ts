import { ApplicationRef, DestroyRef, Injectable, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { ProjectStore } from '../../../state/project/project.store';
import { CanvasViewService } from '../../../services/canvas-view.service';
import { EditorViewportService } from '../../../services/editor-viewport.service';
import { PointerGestureService } from '../../../services/pointer-gesture.service';
import { FrameScrollService } from '../../../services/frame-scroll.service';
import { ElementImagesService } from '../../../services/element-images.service';
import { hitTestElement } from '../../../helpers/element-geometry.helper';
import { readTheme } from '../../../helpers/diagram-svg/diagram-svg-base.helper';
import type { Box } from '../../../models/geometry.model';
import type { ShapeView } from '../../../models/shape-view.model';
import { OverviewStateService } from '../../../services/overview-state.service';
import { OverviewRaster } from '../helpers/overview-raster';
import {
   itemsMeet,
   overviewHits,
   overviewItems,
   type OverviewItem,
   type TileContext,
} from '../helpers/overview-scene.helper';
import {
   SpatialIndex,
   levelFor,
   levelScale,
   overlaps,
   tileBox,
   tileId,
   tilesCovering,
   type TileKey,
} from '../helpers/overview-tiles.helper';
import {
   BULK_CHANGE,
   MAX_TILES,
   OVERVIEW_ENTER_ITEMS,
   OVERVIEW_ENTER_ZOOM,
   OVERVIEW_EXIT_ITEMS,
   OVERVIEW_EXIT_ZOOM,
   SETTLE_MS,
   TILE_CONCURRENCY,
} from '../overview.constants';

/** The scene the tiles were drawn from: every item as it was when it last settled. */
interface Baseline {
   items: ReadonlyMap<string, OverviewItem>;
   index: SpatialIndex<OverviewItem>;
   ctx: TileContext;
   theme: number;
}

interface Tile {
   key: TileKey;
   box: Box;
   canvas: HTMLCanvasElement;
   /** Pictures the tile drew without (their thumbnail wasn't ready): redrawn when they arrive. */
   missing: ReadonlySet<string>;
   used: number;
}

/**
 * What the DOM draws while the tiles cover the rest. `spots` are where the tiles drew one of
 * `excluded` (DOM items as they settled, deleted items): each is patched over from the settled
 * scene without them, so nothing shows twice and nothing lingers where it used to be.
 */
export interface OverviewDom {
   ids: ReadonlySet<string>;
   excluded: ReadonlySet<string>;
   spots: ReadonlyMap<string, Box>;
}

/** A spot's stand-in: the settled scene minus the DOM items, drawn over the tiles there. */
interface Patch {
   box: Box;
   sig: string;
   canvas: HTMLCanvasElement;
}

/** Tiles are let go this long after the overview hands back to the DOM. */
const RELEASE_MS = 15_000;

/** The view counts as still this long after it last moved. */
const MOVE_IDLE_MS = 160;

/** Items under the pointer put in the DOM at most (the DOM then picks the one hit). */
const MAX_POINTER_ITEMS = 6;

const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
   a.length === b.length && a.every((id, i) => id === b[i]);

/** Longest side of a patch in device px (bigger spots are cut to around the view). */
const MAX_PATCH_PX = 4096;

/** Past this many items, a DOM island gives up: the DOM draws everything (as it did before the overview). */
const CLOSURE_CAP = 500;

/** `localStorage['dd-overview'] = 'off'` turns the overview off (to compare against the plain DOM). */
const disabled = (): boolean => {
   try {
      return globalThis.localStorage?.getItem('dd-overview') === 'off';
   } catch {
      return false;
   }
};

/**
 * The canvas overview (docs/audits/08-canvas-rendering-profile.md). Zoomed out over many
 * items, the canvas draws the scene from cached tiles and the DOM keeps only what is being
 * worked on, so every interaction still lands on the real DOM:
 *
 * - The tiles show the scene as it last *settled*. An item that changes since (moved,
 *   restyled, edited, added, deleted) is drawn by the DOM until it has been still for
 *   SETTLE_MS outside a gesture; then its tiles are redrawn and the DOM lets go of it.
 * - The selection, the inline edit, the draft, the hovered item, live frames and videos are
 *   always DOM. The pointer's item is promoted on hover; a press that beats the hover is
 *   re-sent to the DOM once the item is there (onPressCapture).
 * - DOM items sit above the canvas, so each one's tile area is cut out and every item that
 *   overlaps it joins the DOM too (its "island"): stacking order stays exactly as drawn.
 */
@Injectable()
export class OverviewService {
   private readonly store = inject(ProjectStore);
   private readonly canvasView = inject(CanvasViewService);
   private readonly viewport = inject(EditorViewportService);
   private readonly gesture = inject(PointerGestureService);
   private readonly frameScroll = inject(FrameScrollService);
   private readonly images = inject(ElementImagesService);
   private readonly state = inject(OverviewStateService);
   private readonly appRef = inject(ApplicationRef);

   private readonly enabled = !disabled();

   readonly dpr = signal(globalThis.devicePixelRatio || 1);

   /** The world rect on screen. */
   readonly view = this.viewport.minimapView$;

   /** Everything on the canvas's own plane, bottom first. */
   readonly items = computed(() => {
      const offsetOf = this.frameScroll.offsetOf$();
      const relTables = this.connectorTables();
      return overviewItems({
         views: this.canvasView.outerViewsAll(),
         tables: this.canvasView.outerTablesAll(),
         connectors: this.canvasView.outerConnectorsAll(),
         diagrams: this.canvasView.outerDiagramsAll(),
         lifelines: this.store.lifelines(),
         messages: this.store.sequenceMessages(),
         layers: this.canvasView.diagramLayers$(),
         connectorTables: relTables,
         domOnly: (v) => this.domOnly(v),
         scrollOf: (id) => offsetOf(id),
      });
   });

   private readonly index = computed(() => new SpatialIndex(this.items()));
   private readonly byId = computed(() => new Map(this.items().map((it) => [it.id, it])));

   /** Relationship id -> the two tables it joins. */
   private readonly connectorTables = computed(() => {
      const tableOf = new Map<string, string>();
      for (const t of this.store.tables()) for (const c of t.columns) tableOf.set(c.id, t.id);
      const out = new Map<string, readonly string[]>();
      for (const r of this.store.relationships()) {
         out.set(r.id, [tableOf.get(r.sourceColumnId) ?? '', tableOf.get(r.targetColumnId) ?? '']);
      }
      return out;
   });

   /** Zoomed out far enough over enough items (with a gap each way, so it doesn't flicker at the line). */
   readonly wanted = linkedSignal<{ zoom: number; on: boolean; count: number }, boolean>({
      source: () => ({
         zoom: this.store.viewport().zoom,
         on: this.enabled,
         // Re-check when items arrive or leave (a project loading in while zoomed out).
         count: this.store.elements().length + this.store.tables().length,
      }),
      computation: (src, prev) => {
         if (!src.on) return false;
         const was = prev?.value ?? false;
         if (src.zoom >= (was ? OVERVIEW_EXIT_ZOOM : OVERVIEW_ENTER_ZOOM)) return false;
         const near = untracked(() => this.index().query(this.view()).length);
         return near >= (was ? OVERVIEW_EXIT_ITEMS : OVERVIEW_ENTER_ITEMS);
      },
   });

   /** The scene the tiles show. */
   private readonly baseline = signal<Baseline | null>(null);
   /** Bumped when the theme changes (table colours aren't part of any item). */
   private readonly themeVersion = signal(0);

   /** Items changed since the tiles were drawn (present now), and items deleted since. */
   readonly dirty = computed(() => {
      const base = this.baseline();
      if (!base) return null;
      const changed: string[] = [];
      for (const it of this.items()) if (base.items.get(it.id)?.key !== it.key) changed.push(it.id);
      const cur = this.byId();
      const deleted: string[] = [];
      for (const id of base.items.keys()) if (!cur.has(id)) deleted.push(id);
      return { changed, deleted, stale: base.theme !== this.themeVersion() };
   });

   /** The items under the pointer (promoted so a press lands on the real DOM). */
   readonly hovered = signal<readonly string[]>([], { equal: sameIds });
   /** Items a press reached before their hover promotion rendered. */
   private readonly forced = signal<readonly string[]>([], { equal: sameIds });

   /** A change too big to show item by item (theme switch, project reload): the DOM draws everything until it settles. */
   private readonly bulk = computed(() => {
      const d = this.dirty();
      if (!d) return false;
      if (d.stale) return true;
      const keep = this.canvasView.neverCulled();
      let n = d.deleted.length;
      for (const id of d.changed) if (!keep.has(id)) n++;
      return n > BULK_CHANGE;
   });

   /** The tiles are drawn and current enough to stand in for the DOM. */
   readonly active = computed(() => this.wanted() && !!this.baseline() && !this.bulk() && this.entered());

   /** What the DOM draws while the overview is on (null: the overview is off, the DOM draws everything). */
   readonly dom = computed<OverviewDom | null>(() => {
      if (!this.active()) return null;
      const d = this.dirty()!;
      const seeds = new Set<string>(this.canvasView.neverCulled());
      for (const id of d.changed) seeds.add(id);
      for (const it of this.items()) if (it.domOnly) seeds.add(it.id);
      let ids = this.stackAbove(seeds);
      if (!ids) return null;
      const extra = [...this.hovered(), ...this.forced()].filter((id) => !ids!.has(id));
      if (extra.length) {
         // The pointer's item only joins if what sits on it stays small (a press re-sends otherwise).
         ids = this.stackAbove(new Set([...seeds, ...extra])) ?? ids;
      }
      const base = this.baseline()!;
      const excluded = new Set([...ids, ...d.deleted]);
      const spots = new Map<string, Box>();
      for (const id of excluded) {
         const was = base.items.get(id);
         if (was) spots.set(id, was.box);
      }
      return { ids, excluded, spots };
   });

   /**
    * `seeds` and everything drawn above them that they touch, transitively: a DOM item sits
    * over the whole canvas, so anything that should cover it has to be DOM too. Null past
    * CLOSURE_CAP (then the DOM draws everything, as before the overview).
    */
   private stackAbove(seeds: ReadonlySet<string>): Set<string> | null {
      const cur = this.byId();
      const index = this.index();
      const ids = new Set<string>();
      const queue: OverviewItem[] = [];
      for (const id of seeds) {
         const it = cur.get(id);
         if (it && !ids.has(id)) {
            ids.add(id);
            queue.push(it);
         }
      }
      while (queue.length) {
         if (ids.size > CLOSURE_CAP) return null;
         const it = queue.pop()!;
         for (const other of index.query(it.box)) {
            if (other.z > it.z && !ids.has(other.id) && itemsMeet(it, other)) {
               ids.add(other.id);
               queue.push(other);
            }
         }
      }
      return ids;
   }

   /** Tiles, by tileId. */
   private readonly tiles = new Map<string, Tile>();
   /** Bumped whenever a tile lands, so the canvas redraws. */
   readonly tilesVersion = signal(0);
   private readonly queue = new Map<string, TileKey>();
   private readonly rendering = new Set<string>();
   private renderGen = 0;
   private settling = false;
   private settleTimer: ReturnType<typeof setTimeout> | null = null;
   private destroyed = false;

   private readonly rasterizer = new OverviewRaster(this.images, (fileId) => this.thumbArrived(fileId));

   /** The tile level matching the current zoom. */
   readonly level = computed(() => levelFor(this.store.viewport().zoom, this.dpr()));

   /** The view moved within the last MOVE_IDLE_MS (pan, zoom). */
   readonly moving = signal(false);
   private moveTimer: ReturnType<typeof setTimeout> | null = null;

   /**
    * The level drawn: the current one, except while the view moves, when the tiles already
    * drawn stay in use for as long as they are close enough (a zoom doesn't redraw the
    * whole view at every step; the exact level is drawn once the view is still).
    */
   readonly drawLevel = linkedSignal<{ level: number; moving: boolean }, number>({
      source: () => ({ level: this.level(), moving: this.moving() }),
      computation: (src, prev) => {
         if (!src.moving || !prev) return src.level;
         return prev.value >= src.level - 1 && prev.value <= src.level + 2 ? prev.value : src.level;
      },
      equal: (a, b) => a === b,
   });

   /** The tiles covered the view once since the overview was wanted (it only takes over then). */
   private readonly entered = signal(false);

   constructor() {
      inject(DestroyRef).onDestroy(() => {
         this.destroyed = true;
         if (this.settleTimer) clearTimeout(this.settleTimer);
         if (this.moveTimer) clearTimeout(this.moveTimer);
         this.state.domIds.set(null);
         this.tiles.clear();
      });

      // The theme changed: every tile is stale.
      effect(() => {
         this.canvasView.theme.themeChanged$();
         untracked(() => this.themeVersion.update((v) => v + 1));
      });

      // Publish the DOM set to the canvas view.
      effect(() => {
         const dom = this.dom();
         this.state.domIds.set(dom ? dom.ids : null);
      });

      // Wanted with nothing drawn yet: draw the view first, then take over.
      effect(() => {
         if (this.wanted() && (!this.baseline() || this.bulk())) untracked(() => this.scheduleSettle(0));
      });

      // Changes settle back into the tiles once things are still.
      effect(() => {
         if (!this.wanted()) return;
         const d = this.dirty();
         if (!d) return;
         if (d.changed.length || d.deleted.length || d.stale) untracked(() => this.scheduleSettle(SETTLE_MS));
      });

      // Zoomed back in for a while: let the tiles go (they'd be stale by the next visit anyway).
      effect((onCleanup) => {
         if (this.wanted() || !this.baseline()) return;
         const t = setTimeout(() => this.release(), RELEASE_MS);
         onCleanup(() => clearTimeout(t));
      });

      // Keep the tiles around the view drawn: only what is on screen while it moves, a ring
      // around it once it is still.
      effect(() => {
         if (!this.wanted() || !this.baseline()) return;
         const view = this.view();
         const level = this.drawLevel();
         const moving = this.moving();
         untracked(() => this.request(tilesCovering(view, level, moving ? 0 : 1)));
      });

      // Note when the view moves (tile drawing backs off meanwhile).
      effect(() => {
         this.view();
         untracked(() => {
            if (!this.moving()) this.moving.set(true);
            if (this.moveTimer) clearTimeout(this.moveTimer);
            this.moveTimer = setTimeout(() => this.moving.set(false), MOVE_IDLE_MS);
         });
      });

      // Take over once the tiles cover the view (never with gaps showing); let go when not wanted.
      effect(() => {
         const ready = this.wanted() && !!this.baseline() && !this.bulk();
         if (!ready) {
            untracked(() => this.entered.set(false));
            return;
         }
         this.tilesVersion();
         const view = this.view();
         const level = this.drawLevel();
         untracked(() => {
            if (!this.entered() && tilesCovering(view, level, 0).every((k) => this.tiles.has(tileId(k)))) {
               this.entered.set(true);
            }
         });
      });
   }

   private release(): void {
      this.renderGen++;
      this.queue.clear();
      this.tiles.clear();
      this.patches.clear();
      this.baseline.set(null);
      this.tilesVersion.update((v) => v + 1);
   }

   // ---- Pointer ----------------------------------------------------------------------------

   /** The items drawn at a client point, topmost first (none while the overview is off). */
   itemsAt(clientX: number, clientY: number): OverviewItem[] {
      if (!this.active()) return [];
      const p = this.viewport.toWorldRaw(clientX, clientY);
      const zoom = this.store.viewport().zoom;
      const tol = 4 / zoom;
      const near = this.index().query({ x0: p.x - tol, y0: p.y - tol, x1: p.x + tol, y1: p.y + tol });
      const byId = this.elementById();
      const hits = overviewHits(near, p, tol, (id, q, t) => {
         const el = byId.get(id);
         if (!el || this.frameScroll.clippedAt(id, q)) return false;
         const o = this.frameScroll.offsetOf$()(this.byId().get(id)?.view?.frameScroll);
         return hitTestElement(el, { x: q.x + o.x, y: q.y + o.y }, t);
      });
      return hits.slice(0, MAX_POINTER_ITEMS);
   }

   private readonly elementById = computed(() => new Map(this.store.elements().map((e) => [e.id, e])));

   /** Pointer moved over the canvas: promote the item under it (only with nothing pressed). */
   onHover(event: PointerEvent | null): void {
      if (!event || event.buttons || this.gesture.mode !== 'idle') {
         if (!event) this.hovered.set([]);
         return;
      }
      this.hovered.set(this.itemsAt(event.clientX, event.clientY).map((it) => it.id));
   }

   /**
    * A press on the canvas (capture phase). If it hit an item the tiles draw but the DOM
    * doesn't yet, render the item now and re-send the press to it, so it behaves exactly
    * as a press on the DOM item would.
    */
   onPressCapture(event: PointerEvent, world: HTMLElement): void {
      if (!event.isTrusted || !this.active()) return;
      const target = event.target as Element | null;
      // Already on a DOM item (or a handle, a toolbar...): nothing to do.
      if (target && target !== world && !target.classList.contains('canvas') && !target.closest('.overview-canvas, .grid')) {
         return;
      }
      const hits = this.itemsAt(event.clientX, event.clientY).map((it) => it.id);
      const dom = this.dom();
      if (!hits.some((id) => !dom?.ids.has(id))) return;
      this.forced.set(hits);
      this.appRef.tick();
      const under = document.elementFromPoint(event.clientX, event.clientY);
      if (!under || under === target || !world.contains(under)) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      under.dispatchEvent(
         new PointerEvent(event.type, {
            bubbles: true,
            cancelable: true,
            composed: true,
            clientX: event.clientX,
            clientY: event.clientY,
            screenX: event.screenX,
            screenY: event.screenY,
            button: event.button,
            buttons: event.buttons,
            pointerId: event.pointerId,
            pointerType: event.pointerType,
            isPrimary: event.isPrimary,
            pressure: event.pressure,
            width: event.width,
            height: event.height,
            ctrlKey: event.ctrlKey,
            shiftKey: event.shiftKey,
            altKey: event.altKey,
            metaKey: event.metaKey,
            detail: event.detail,
         })
      );
   }

   /** The pointer let go: a forced item goes back to following the hover. */
   onRelease(): void {
      this.forced.set([]);
   }

   // ---- Drawing --------------------------------------------------------------------------

   /** Draw the cached tiles of the view into a 2D context set up in world coordinates. */
   paint(ctx: CanvasRenderingContext2D, view: Box, dom: OverviewDom | null): void {
      const level = this.drawLevel();
      const now = performance.now();
      // Other levels first (stretched stand-ins while the right one renders), the exact level last.
      const shown = [...this.tiles.values()]
         .filter((t) => Math.abs(t.key.level - level) <= 3 && overlaps(t.box, view))
         .sort((a, b) => Math.abs(b.key.level - level) - Math.abs(a.key.level - level) || a.key.level - b.key.level);
      ctx.imageSmoothingQuality = 'high';
      for (const t of shown) {
         if (t.key.level === level) t.used = now;
         ctx.drawImage(t.canvas, t.box.x0, t.box.y0, t.box.x1 - t.box.x0, t.box.y1 - t.box.y0);
      }
      if (dom) this.paintSpots(ctx, view, dom);
   }

   /** Patch the spots of what the DOM draws now (and of what is gone). */
   private paintSpots(ctx: CanvasRenderingContext2D, view: Box, dom: OverviewDom): void {
      const base = this.baseline();
      if (!base) return;
      const changed = new Set(this.dirty()?.changed ?? []);
      const wanted = new Set<string>();
      for (const [id, spot] of dom.spots) {
         if (!overlaps(spot, view)) continue;
         wanted.add(id);
         const box = this.patchBox(spot, view);
         const sig = this.patchSig(box, dom.excluded, base);
         const p = this.patches.get(id);
         if (p && p.sig === sig) {
            ctx.clearRect(p.box.x0, p.box.y0, p.box.x1 - p.box.x0, p.box.y1 - p.box.y0);
            ctx.drawImage(p.canvas, p.box.x0, p.box.y0, p.box.x1 - p.box.x0, p.box.y1 - p.box.y0);
            continue;
         }
         // Until the patch lands: a moved or deleted item's old drawing is cleared (no ghost),
         // an unchanged one is left (the DOM copy covers it).
         if (changed.has(id) || !this.byId().has(id)) ctx.clearRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
         this.requestPatch(id, box, sig, dom.excluded, base);
      }
      for (const id of this.patches.keys()) if (!wanted.has(id)) this.patches.delete(id);
   }

   /** A spot's patch area: the spot, cut to around the view when it is huge on screen. */
   private patchBox(spot: Box, view: Box): Box {
      const scale = levelScale(this.drawLevel());
      if ((spot.x1 - spot.x0) * scale <= MAX_PATCH_PX && (spot.y1 - spot.y0) * scale <= MAX_PATCH_PX) return spot;
      const w = view.x1 - view.x0;
      const h = view.y1 - view.y0;
      // Snapped to half views, so small pans keep the same patch.
      const sx = Math.floor(view.x0 / (w / 2)) * (w / 2) - w / 2;
      const sy = Math.floor(view.y0 / (h / 2)) * (h / 2) - h / 2;
      return {
         x0: Math.max(spot.x0, sx),
         y0: Math.max(spot.y0, sy),
         x1: Math.min(spot.x1, sx + w * 2.5),
         y1: Math.min(spot.y1, sy + h * 2.5),
      };
   }

   /** What a patch depends on: its area, level, and which settled items in it are left out. */
   private patchSig(box: Box, excluded: ReadonlySet<string>, base: Baseline): string {
      const out = base.index
         .query(box)
         .filter((it) => excluded.has(it.id))
         .map((it) => it.id)
         .sort();
      return `${this.drawLevel()}|${box.x0},${box.y0},${box.x1},${box.y1}|${out.join(',')}`;
   }

   private readonly patches = new Map<string, Patch>();
   private readonly patching = new Set<string>();

   private requestPatch(id: string, box: Box, sig: string, excluded: ReadonlySet<string>, base: Baseline): void {
      const key = `${id}|${sig}`;
      if (this.patching.has(key)) return;
      this.patching.add(key);
      const scale = levelScale(this.drawLevel());
      const items = base.index.query(box).filter((it) => !excluded.has(it.id));
      void this.rasterizer.draw(items, box, scale, base.ctx).then((r) => {
         this.patching.delete(key);
         if (!r || this.destroyed || this.baseline() !== base) return;
         this.patches.set(id, { box, sig, canvas: r.canvas });
         this.tilesVersion.update((v) => v + 1);
      });
   }

   // ---- Settling -------------------------------------------------------------------------

   private scheduleSettle(delay: number): void {
      if (this.settleTimer) clearTimeout(this.settleTimer);
      this.settleTimer = setTimeout(() => {
         this.settleTimer = null;
         void this.settle();
      }, delay);
   }

   /**
    * Fold the current scene into the tiles: redraw the tiles on screen that changed items
    * touch (or all of them, the first time and after a theme change), drop the rest of the
    * touched tiles, then swap the new scene in at once so the DOM lets go cleanly.
    */
   private async settle(): Promise<void> {
      if (this.destroyed || !this.wanted()) return;
      if (this.settling || this.gesture.mode !== 'idle' || this.gesture.gestureActive()) {
         this.scheduleSettle(SETTLE_MS);
         return;
      }
      this.settling = true;
      try {
         const base = this.baseline();
         const d = this.dirty();
         const items = this.items();
         const theme = this.themeVersion();
         const all = !base || !d || d.stale;
         const touched: Box[] = [];
         if (!all) {
            const cur = this.byId();
            for (const id of [...d.changed, ...d.deleted]) {
               for (const b of [cur.get(id)?.box, base.items.get(id)?.box]) if (b) touched.push(b);
            }
            if (!touched.length) return;
         }
         const next = this.makeBaseline(items, theme);
         const keys = tilesCovering(this.view(), this.drawLevel(), 0).filter(
            (k) => all || touched.some((b) => overlaps(b, tileBox(k)))
         );
         const gen = ++this.renderGen;
         const drawn = await Promise.all(keys.map((k) => this.renderTile(k, next)));
         if (this.destroyed || gen !== this.renderGen) return;
         // Every other tile the changes touch is out of date: drop it (it redraws when needed).
         for (const [id, t] of this.tiles) {
            if (all || touched.some((b) => overlaps(b, t.box))) this.tiles.delete(id);
         }
         keys.forEach((k, n) => {
            const t = drawn[n];
            if (t) this.tiles.set(tileId(k), t);
         });
         this.queue.clear();
         this.patches.clear();
         this.baseline.set(next);
         this.trim();
         this.tilesVersion.update((v) => v + 1);
      } finally {
         this.settling = false;
      }
   }

   private makeBaseline(items: readonly OverviewItem[], theme: number): Baseline {
      const { theme: colors, dispose } = readTheme();
      dispose();
      return {
         items: new Map(items.map((it) => [it.id, it])),
         index: new SpatialIndex(items),
         theme,
         ctx: {
            theme: colors,
            imageData: this.rasterizer.thumbs,
            sequences: {
               diagrams: this.store.sequenceDiagrams(),
               lifelines: this.store.lifelines(),
               messages: this.store.sequenceMessages(),
            },
         },
      };
   }

   // ---- Tiles ----------------------------------------------------------------------------

   /** Queue the missing tiles among `keys` (in order) and start drawing. */
   private request(keys: readonly TileKey[]): void {
      for (const k of keys) {
         const id = tileId(k);
         if (!this.tiles.has(id) && !this.rendering.has(id)) this.queue.set(id, k);
      }
      // Drop queued tiles the view has left behind.
      const wantedIds = new Set(keys.map(tileId));
      for (const id of this.queue.keys()) if (!wantedIds.has(id)) this.queue.delete(id);
      this.pump();
   }

   private pump(): void {
      const base = this.baseline();
      if (!base || this.destroyed) return;
      // One at a time while the view moves (each tile is rasterized on the main thread).
      const limit = this.moving() ? 1 : TILE_CONCURRENCY;
      while (this.rendering.size < limit && this.queue.size) {
         const [id, key] = this.queue.entries().next().value!;
         this.queue.delete(id);
         this.rendering.add(id);
         const gen = this.renderGen;
         void this.renderTile(key, base).then((tile) => {
            this.rendering.delete(id);
            // A settle since then redrew (or dropped) tiles from a newer scene: this one is stale.
            if (tile && gen === this.renderGen && this.baseline() === base) {
               this.tiles.set(id, tile);
               this.trim();
               this.tilesVersion.update((v) => v + 1);
            }
            this.pump();
         });
      }
   }

   /** Draw one tile of `base`'s scene. */
   private async renderTile(key: TileKey, base: Baseline): Promise<Tile | null> {
      const box = tileBox(key);
      const r = await this.rasterizer.draw(base.index.query(box), box, levelScale(key.level), base.ctx);
      return r ? { key, box, canvas: r.canvas, missing: r.missing, used: performance.now() } : null;
   }

   /** Least recently drawn tiles go first once over the budget (at least 2.5 views' worth). */
   private trim(): void {
      const view = this.view();
      const level = this.drawLevel();
      const need = tilesCovering(view, level, 1).length;
      const budget = Math.max(MAX_TILES, Math.ceil(need * 2.5));
      if (this.tiles.size <= budget) return;
      const order = [...this.tiles.entries()].sort((a, b) => a[1].used - b[1].used);
      for (const [id] of order.slice(0, this.tiles.size - budget)) this.tiles.delete(id);
   }

   // ---- Pictures ---------------------------------------------------------------------------

   /** A picture's thumbnail arrived: redraw the tiles that went without it (they stay up meanwhile). */
   private thumbArrived(fileId: string): void {
      const base = this.baseline();
      if (!base || this.destroyed) return;
      for (const t of [...this.tiles.values()].filter((t) => t.missing.has(fileId))) {
         const id = tileId(t.key);
         void this.renderTile(t.key, base).then((tile) => {
            if (tile && this.baseline() === base && this.tiles.get(id) === t) {
               this.tiles.set(id, tile);
               this.tilesVersion.update((v) => v + 1);
            }
         });
      }
   }

   /** Live frames, videos and GIFs keep playing in the DOM. */
   private domOnly(v: ShapeView): boolean {
      if (v.embed) return true;
      const fileId = v.image?.fileId;
      if (!fileId) return false;
      const kind = this.images.kind(fileId);
      return kind === 'video' || kind === 'gif';
   }
}
