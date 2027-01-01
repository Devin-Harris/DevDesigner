import { DestroyRef, inject, Injectable } from '@angular/core';
import type { PointModel } from '@devdesigner/shared';
import { frameContents } from '../helpers/frame-contents.helper';
import { ProjectStore, type SequenceLayoutSnapshot } from '../state/project/project.store';
import type { ItemMoves } from '../state/project/models/project-state.model';
import { CanvasViewService } from './canvas-view.service';

/** Key presses closer together than this are one undo step. */
const SETTLE_MS = 600;

/** What the arrow keys may reach in other sub-features; the editor entry wires it with `connect`. */
export interface NudgeHost {
   followRoutes(start: Map<string, PointModel>): void;
}

interface Run {
   elements: Map<string, PointModel>;
   tables: Map<string, PointModel>;
   waypoints: Map<string, PointModel[]>;
   sequences: Map<string, SequenceLayoutSnapshot>;
   timer: ReturnType<typeof setTimeout>;
}

/** Moves the selection with the arrow keys. A run of presses is saved live and undone in one step. */
@Injectable()
export class NudgeService {
   private readonly store = inject(ProjectStore);
   private readonly canvasView = inject(CanvasViewService);
   private host!: NudgeHost;
   private run: Run | null = null;

   constructor() {
      // A press of the mouse (a drag, a button such as Undo) ends the run as well.
      const settle = (): void => this.settle();
      window.addEventListener('pointerdown', settle, true);
      inject(DestroyRef).onDestroy(() => {
         window.removeEventListener('pointerdown', settle, true);
         this.settle();
      });
   }

   connect(host: NudgeHost): void {
      this.host = host;
   }

   /** Move what is selected by (dx, dy) canvas units. False when there is nothing the keys may move. */
   nudge(dx: number, dy: number): boolean {
      if (!this.store.canEdit()) return false;
      const items = this.items();
      if (!items) return false;
      const run = this.runFor(items);
      const at = new Map(this.store.tables().map((t) => [t.id, { x: t.x, y: t.y }]));
      const by = (p: PointModel): PointModel => ({ x: p.x + dx, y: p.y + dy });
      const pick = <T extends PointModel & { id: string }>(
         all: readonly T[],
         start: ReadonlyMap<string, unknown>
      ): Map<string, PointModel> => new Map(all.filter((i) => start.has(i.id)).map((i) => [i.id, by(i)]));
      this.store.moveItemsLocal({
         elements: pick(this.store.elements(), run.elements),
         tables: pick(this.store.tables(), run.tables),
      });
      for (const id of run.sequences.keys()) {
         const s = this.store.sequenceDiagramSnapshot(id);
         if (s) this.store.shiftSequence(id, s.startXs, dx, s.startOriginY, dy, s.startRows);
      }
      if (run.tables.size) this.host.followRoutes(at);
      return true;
   }

   /** End the current run of presses: save it as one undo step. */
   settle(): void {
      const run = this.run;
      if (!run) return;
      this.run = null;
      clearTimeout(run.timer);
      const now = <T extends PointModel & { id: string }>(
         all: readonly T[],
         start: ReadonlyMap<string, unknown>
      ): Map<string, PointModel> => new Map(all.filter((i) => start.has(i.id)).map((i) => [i.id, { x: i.x, y: i.y }]));
      const waypoints = new Map<string, PointModel[]>(
         this.store
            .relationships()
            .filter((r) => run.waypoints.has(r.id))
            .map((r) => [r.id, [...(r.waypoints ?? [])]])
      );
      const after: ItemMoves = {
         elements: now(this.store.elements(), run.elements),
         tables: now(this.store.tables(), run.tables),
         waypoints,
      };
      // Recorded before this returns: an undo that ended the run must find it.
      this.store.batchHistorySync(() => {
         this.store.recordItemMoves({ elements: run.elements, tables: run.tables, waypoints: run.waypoints }, after);
         for (const [id, before] of run.sequences) this.saveSequence(id, before);
      });
   }

   /** The live shift of a diagram is local only: persist where it ended up. */
   private saveSequence(id: string, before: SequenceLayoutSnapshot): void {
      const after = this.canvasView.layoutSnapshot(id);
      for (const [lid, x] of after.lifelineXs) this.store.moveLifeline(lid, x);
      for (const [mid, y] of after.messageYs) this.store.moveMessage(mid, y);
      void this.store.updateSequenceConfig(id, { rowSpacing: after.rowSpacing, originY: after.originY });
      this.store.recordSequenceLayout(id, before, after);
   }

   /** The run in progress when it moves these same items, else a new one starting here. */
   private runFor(items: { elements: Set<string>; tables: Set<string>; diagrams: Set<string> }): Run {
      const same = (a: ReadonlySet<string>, b: ReadonlyMap<string, unknown>): boolean =>
         a.size === b.size && [...a].every((id) => b.has(id));
      let run = this.run;
      if (
         run &&
         same(items.elements, run.elements) &&
         same(items.tables, run.tables) &&
         same(items.diagrams, run.sequences)
      ) {
         clearTimeout(run.timer);
      } else {
         this.settle();
         const at = <T extends PointModel & { id: string }>(all: readonly T[], ids: ReadonlySet<string>) =>
            new Map(all.filter((i) => ids.has(i.id)).map((i) => [i.id, { x: i.x, y: i.y }]));
         const columns = new Set(
            this.store
               .tables()
               .filter((t) => items.tables.has(t.id))
               .flatMap((t) => t.columns.map((c) => c.id))
         );
         run = {
            elements: at(this.store.elements(), items.elements),
            tables: at(this.store.tables(), items.tables),
            waypoints: new Map(
               this.store
                  .relationships()
                  .filter(
                     (r) => r.waypoints?.length && (columns.has(r.sourceColumnId) || columns.has(r.targetColumnId))
                  )
                  .map((r) => [r.id, [...(r.waypoints ?? [])]])
            ),
            sequences: new Map([...items.diagrams].map((id) => [id, this.canvasView.layoutSnapshot(id)])),
            timer: setTimeout(() => undefined, 0),
         };
         this.run = run;
      }
      run.timer = setTimeout(() => this.settle(), SETTLE_MS);
      return run;
   }

   /**
    * The selected items with everything inside selected frames. Slides are left out: the arrow
    * keys move what is on a slide, never the presentation itself.
    */
   private items(): { elements: Set<string>; tables: Set<string>; diagrams: Set<string> } | null {
      const slides = new Set(this.store.slideFrames().map((f) => f.id));
      const elements = new Set(this.store.selectedElementIds().filter((id) => !slides.has(id)));
      const tables = new Set(this.store.selectedTableIds());
      const diagrams = new Set(this.store.selectedDiagramIds());
      if (!elements.size && !tables.size && !diagrams.size) return null;
      const inner = frameContents(
         elements,
         this.store.elements(),
         this.store.tables(),
         this.store.sequenceDiagrams(),
         this.store.lifelines(),
         this.store.sequenceMessages(),
         this.store.shownSlideIds()
      );
      inner.elementIds.forEach((id) => elements.add(id));
      inner.tableIds.forEach((id) => tables.add(id));
      inner.diagramIds.forEach((id) => diagrams.add(id));
      return { elements, tables, diagrams };
   }
}
