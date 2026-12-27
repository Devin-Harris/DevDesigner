import { computed, effect, inject, Injectable, signal, untracked, type Signal } from '@angular/core';
import {
   layoutOf,
   masterOf,
   presentableSlides,
   presentationOf,
   type CanvasElementModel,
   type RelationshipModel,
   type TableModel,
} from '@devdesigner/shared';
import { ThemeService } from '../../../../../core/theme/theme.service';
import { FontMetricsService } from '../../../services/font-metrics.service';
import { ProjectStore } from '../../../state/project/project.store';
import { FramePictureIndex } from '../../../helpers/frame-picture.helper';
import { placeholderGhosts } from '../../../helpers/layout-placeholders';
import { SlideRenderService } from './slide-render.service';

/** Debounce between an edit and re-rendering the thumbnails it touched. */
const RENDER_DEBOUNCE_MS = 350;
/** Rendering gives way to input and painting after about this long. */
const RENDER_SLICE_MS = 12;

/** A mounted part's frames, and whether the part is on screen. */
interface ThumbnailSource {
   frames: Signal<readonly CanvasElementModel[]>;
   onScreen: Signal<boolean>;
}

const ALWAYS = signal(true).asReadonly();

/**
 * Slide, layout and master thumbnails for every slides-panel part of one editor. Each
 * mounted part registers the frames it shows; one debounced watcher renders the union,
 * and only frames whose inputs changed (perf P2.6 / P3.5). Before, each of the up to ten
 * mounted parts kept its own cache and re-rendered the same slides independently.
 *
 * Only parts that are on screen are rendered for: a deck elsewhere on the canvas keeps the
 * thumbnails it has and catches up when it comes into view. Rendering runs in short slices,
 * so a long deck fills in without blocking the editor.
 */
@Injectable()
export class SlideThumbnailsService {
   private readonly store = inject(ProjectStore);
   private readonly render = inject(SlideRenderService);
   private readonly theme = inject(ThemeService);
   private readonly fonts = inject(FontMetricsService);

   private readonly sources = signal<readonly ThumbnailSource[]>([]);
   private readonly _thumbs = signal<ReadonlyMap<string, string>>(new Map());
   /** Data-URL thumbnail per frame id. */
   readonly thumbs = this._thumbs.asReadonly();
   /** Inputs each thumbnail was last rendered from. */
   private readonly deps = new Map<string, readonly unknown[]>();
   private token = 0;

   /** Every frame some mounted part shows, once each. */
   private readonly wanted = computed(() => {
      const byId = new Map<string, CanvasElementModel>();
      for (const source of this.sources()) for (const f of source.frames()) byId.set(f.id, f);
      return [...byId.values()];
   });
   /** Those shown by a part that is on screen. */
   private readonly visible = computed(() => {
      const ids = new Set<string>();
      for (const source of this.sources()) if (source.onScreen()) for (const f of source.frames()) ids.add(f.id);
      return ids;
   });

   private readonly watch = effect((onCleanup) => {
      const frames = this.wanted();
      const visible = this.visible();
      if (!visible.size) {
         // Nothing to draw for now, so edits need not be watched either.
         untracked(() => this.forget(frames));
         return;
      }
      // Anything that can appear on a slide.
      this.store.elements();
      this.store.tables();
      this.store.relationships();
      this.store.sequenceDiagrams();
      this.store.lifelines();
      this.store.sequenceMessages();
      this.theme.dark$();
      this.fonts.fontsLoaded$();
      const timer = setTimeout(() => void untracked(() => this.refresh(frames, visible)), RENDER_DEBOUNCE_MS);
      onCleanup(() => clearTimeout(timer));
   });

   /** Show thumbnails for `frames` (while `onScreen`) until the returned release is called. */
   register(frames: Signal<readonly CanvasElementModel[]>, onScreen: Signal<boolean> = ALWAYS): () => void {
      const source: ThumbnailSource = { frames, onScreen };
      this.sources.update((list) => [...list, source]);
      return () => this.sources.update((list) => list.filter((s) => s !== source));
   }

   /** Drop the thumbnails of frames no mounted part shows any more. */
   private forget(frames: readonly CanvasElementModel[]): void {
      const ids = new Set(frames.map((f) => f.id));
      for (const id of [...this.deps.keys()]) if (!ids.has(id)) this.deps.delete(id);
      if ([...this._thumbs().keys()].some((id) => !ids.has(id))) {
         this._thumbs.set(new Map([...this._thumbs()].filter(([id]) => ids.has(id))));
      }
   }

   /**
    * Re-render only the frames whose content changed. Store rows are immutable, so a
    * frame is unchanged when it and every row drawn on it are the same object references
    * as at its last render; edits elsewhere on the canvas render nothing.
    */
   private async refresh(frames: readonly CanvasElementModel[], visible: ReadonlySet<string>): Promise<void> {
      this.forget(frames);
      const inputs = this.inputsReader();
      const dirty: CanvasElementModel[] = [];
      const deps = new Map<string, readonly unknown[]>();
      for (const f of frames) {
         if (!visible.has(f.id)) continue;
         const now = inputs(f);
         if (sameInputs(this.deps.get(f.id), now)) {
            // Adopt the new rows, so later comparisons stay cheap reference checks.
            this.deps.set(f.id, now);
         } else {
            deps.set(f.id, now);
            dirty.push(f);
         }
      }
      this.render.loadImages([...deps.values()].flatMap((rows) => rows.filter(isPicture)));
      // A newer refresh replaces this one; what it finished stays, the rest is still dirty.
      const token = (this.token += 1);
      let batch = 1;
      for (let i = 0; i < dirty.length; ) {
         const slice = dirty.slice(i, i + batch);
         const started = performance.now();
         const rendered = await this.render.render(slice, { fonts: false, ghosts: true, picture: true });
         if (token !== this.token) return;
         const next = new Map(this._thumbs());
         for (const r of rendered) next.set(r.id, SlideRenderService.dataUrl(r.svg));
         for (const f of slice) this.deps.set(f.id, deps.get(f.id)!);
         this._thumbs.set(next);
         i += slice.length;
         // Settle on as many slides per slice as fit in the time allowed.
         const each = Math.max(0.1, (performance.now() - started) / slice.length);
         batch = Math.min(batch * 2, Math.max(1, Math.floor(RENDER_SLICE_MS / each)));
         if (i < dirty.length) await nextTask();
         if (token !== this.token) return;
      }
   }

   /**
    * Lists everything a frame's thumbnail is drawn from (the rows `SlideRenderService` uses),
    * for as many frames as asked: what they share is worked out once.
    */
   private inputsReader(): (frame: CanvasElementModel) => readonly unknown[] {
      const slideFrames = this.store.slideFrames();
      const all = this.store.relationships();
      const index = new FramePictureIndex({
         elements: this.store.elements(),
         tables: this.store.tables(),
         relationships: all,
         diagrams: this.store.sequenceDiagrams(),
         lifelines: this.store.lifelines(),
         messages: this.store.sequenceMessages(),
      });
      const slot = (id: string): CanvasElementModel | undefined => index.element(id);
      // Fields ({{slide}} / {{total}}) change with the deck's order and size.
      const deckIds = new Map<string, string[]>();
      for (const f of presentableSlides(slideFrames)) {
         const name = presentationOf(f);
         const ids = deckIds.get(name);
         if (ids) ids.push(f.id);
         else deckIds.set(name, [f.id]);
      }
      const deckOrder = new Map([...deckIds].map(([name, ids]) => [name, ids.join()]));
      const relationshipsOf = new Map<readonly TableModel[], readonly RelationshipModel[]>();
      const joined = (tables: readonly TableModel[]): readonly RelationshipModel[] => {
         if (!tables.length) return [];
         let found = relationshipsOf.get(tables);
         if (!found) {
            const columns = new Set(tables.flatMap((t) => t.columns.map((c) => c.id)));
            found = all.filter((r) => columns.has(r.sourceColumnId) || columns.has(r.targetColumnId));
            relationshipsOf.set(tables, found);
         }
         return found;
      };
      return (frame) => {
         const mine = index.contentFor(frame, layoutOf(frame, slideFrames)?.id, masterOf(frame, slideFrames)?.id);
         return [
            frame,
            // Thumbnails bake in the theme's colors.
            this.theme.dark$(),
            // Text is laid out in the web fonts loaded so far.
            this.fonts.generation,
            deckOrder.get(presentationOf(frame)) ?? '',
            // Layout items arrive as re-stacked copies; compare the stored rows instead.
            // Other frames only matter to the lines routed inside them.
            ...mine.elements
               .filter((e) => e.type !== 'frame' || e.slideId || mine.tables.length > 0)
               .map((e) => index.element(e.id) ?? e),
            // Empty placeholders are drawn from their layout slot: redraw when either changes.
            ...placeholderGhosts(frame.id, index.ownedBy(frame.id), slot).sources,
            ...mine.tables,
            ...mine.diagrams,
            ...mine.lifelines,
            ...mine.messages,
            ...joined(mine.tables),
         ];
      };
   }
}

function isPicture(row: unknown): row is CanvasElementModel {
   return typeof row === 'object' && row !== null && !!(row as Partial<CanvasElementModel>).fileId;
}

/** Let input, timers and painting run before going on. */
function nextTask(): Promise<void> {
   return new Promise((resolve) => setTimeout(resolve));
}

/**
 * Whether a frame's thumbnail inputs are unchanged. `[0]` is the frame; rows that are
 * not the same reference still match when they differ only by the frame's own move
 * (the picture is cropped to the frame, so dragging a whole slide looks identical).
 */
export function sameInputs(a: readonly unknown[] | undefined, b: readonly unknown[]): boolean {
   if (!a || a.length !== b.length) return false;
   const fa = a[0] as CanvasElementModel;
   const fb = b[0] as CanvasElementModel;
   const dx = fb.x - fa.x;
   const dy = fb.y - fa.y;
   return a.every(
      (v, i) => v === b[i] || (typeof v === 'object' && v !== null && shiftedKey(v, 0, 0) === shiftedKey(b[i], dx, dy))
   );
}

/** A row's JSON with its world-space position fields shifted back by (dx, dy). */
function shiftedKey(row: unknown, dx: number, dy: number): string {
   const r = row as Record<string, unknown>;
   const out: Record<string, unknown> = { ...r };
   if (typeof r['x'] === 'number') out['x'] = (r['x'] as number) - dx;
   if (typeof r['y'] === 'number') out['y'] = (r['y'] as number) - dy;
   if (typeof r['originY'] === 'number') out['originY'] = (r['originY'] as number) - dy;
   if (Array.isArray(r['waypoints'])) {
      out['waypoints'] = (r['waypoints'] as { x: number; y: number }[]).map((p) => ({
         ...p,
         x: p.x - dx,
         y: p.y - dy,
      }));
   }
   return JSON.stringify(out);
}
