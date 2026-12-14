import { DestroyRef, inject, type Signal } from '@angular/core';
import { patchState, signalStoreFeature, type, withProps, type WritableStateSource } from '@ngrx/signals';
import { firstValueFrom } from 'rxjs';
import type {
   BatchUpdateDto,
   SchemaModel,
   SequenceDiagramModel,
   TableModel,
   UpdateSequenceDiagramDto,
   UpdateTableDto,
} from '@devdesigner/shared';
import type { ProjectState } from '../models/project-state.model';
import type { ProjectApis, SchemaWriter } from './project-props.feature';
import { runtimeConfig } from '../../../../../core/config/runtime-config';
import { isSandboxId } from '../../../../../core/sandbox/sandbox.helpers';
import { mergeElementPatches } from '../helpers/slide-patch.helper';

/** Row kinds `PATCH /batch` can delete. */
type DeleteSection = keyof NonNullable<BatchUpdateDto['deletes']>;

type QueueHost = WritableStateSource<ProjectState> & {
   projectId: Signal<string | null>;
   schema: Signal<SchemaModel | null>;
   stale: Signal<boolean>;
   _api: ProjectApis;
   _schema: SchemaWriter;
};

export type BatchSection =
   'tables' | 'columns' | 'indexes' | 'elements' | 'diagrams' | 'lifelines' | 'messages' | 'relationships';

/**
 * The write queue (perf audit "write-queue module"): debounced timers, the per-row request
 * queue with optimistic rollback (`checkpoint` / `optimistic`), merged field patches
 * (`commitPatch`) and the staged batch every move and field edit goes through. Method features
 * reach it as `store._queue`.
 */
function createSaveQueue(store: QueueHost) {
   const { setSchema, mapTable, mapDiagram } = store._schema;
   const { projectsApi, snackBar } = store._api;
   const timers = new Map<string, ReturnType<typeof setTimeout>>();
   const timerFns = new Map<string, () => void>();

   function debounce(key: string, fn: () => void, ms = 500): void {
      const existing = timers.get(key);
      if (existing) {
         clearTimeout(existing);
      }
      timerFns.set(key, fn);
      timers.set(
         key,
         setTimeout(() => {
            timers.delete(key);
            timerFns.delete(key);
            fn();
         }, ms)
      );
   }

   let savesInFlight = 0;
   let saveFailed = false;

   async function runSave<T>(action: () => Promise<T>): Promise<T> {
      // A cached copy on screen is a paint hint only (RP4.2): never write from it.
      if (store.stale()) throw new Error('The project is still loading.');
      savesInFlight++;
      patchState(store, { saveStatus: 'saving' });
      try {
         return await action();
      } catch (err) {
         saveFailed = true;
         throw err;
      } finally {
         savesInFlight--;
         if (!savesInFlight) {
            patchState(store, { saveStatus: saveFailed ? 'error' : 'saved' });
            saveFailed = false;
         }
      }
   }

   // ---- Optimistic writes ----
   // Deletes and moves apply to the local schema immediately; the request is
   // queued per entity (so a move, an edit and a delete of the same row reach the
   // server in order) and the local change is rolled back if the server rejects it.
   const queues = new Map<string, Promise<unknown>>();
   // All writes chain here (a staged batch, a delete and a create of the same
   // row must land in order); `queues` only tracks per-row pending work.
   let writeChain: Promise<unknown> = Promise.resolve();
   // Optimistically created elements the server rejected; later queued ops on
   // them fail too, and their rollbacks must not bring them back.
   const failedCreates = new Set<string>();
   const queueDepth = new Map<string, number>();

   function enqueue<T>(key: string, fn: () => Promise<T>): Promise<T> {
      // Any other write closes the delete group, so no write ever runs out of order (PN-3).
      if (deleteGroup && !deleteGroup.keys.has(key)) deleteGroup.open = false;
      const run = writeChain.catch(() => undefined).then(fn);
      const tail = run.catch(() => undefined);
      writeChain = tail;
      queues.set(key, tail);
      queueDepth.set(key, (queueDepth.get(key) ?? 0) + 1);
      void tail.then(() => {
         const depth = (queueDepth.get(key) ?? 1) - 1;
         if (depth) {
            queueDepth.set(key, depth);
         } else {
            queueDepth.delete(key);
            queues.delete(key);
         }
      });
      return run;
   }

   /** Resolves once every queued write (including ones queued while waiting) has finished. */
   async function settled(): Promise<void> {
      let tail: Promise<unknown>;
      do {
         tail = writeChain;
         await tail.catch(() => undefined);
      } while (tail !== writeChain);
   }

   /** True while an edit is staged, debounced or queued and not yet answered. */
   function hasPendingWrites(): boolean {
      return timers.size > 0 || queueDepth.size > 0;
   }

   /** True when no request other than the one now finishing is queued for `key`. */
   function queueSettling(key: string): boolean {
      return (queueDepth.get(key) ?? 0) <= 1;
   }

   type Collection = 'tables' | 'relationships' | 'elements' | 'sequenceDiagrams' | 'lifelines' | 'sequenceMessages';
   const COLLECTIONS: Collection[] = [
      'tables',
      'relationships',
      'elements',
      'sequenceDiagrams',
      'lifelines',
      'sequenceMessages',
   ];
   type Row = { id: string };

   /**
    * Snapshot the schema before a local change. The returned `seal` diffs the
    * snapshot against the current schema and returns a rollback that restores
    * the rows the change touched (re-inserting removed ones at their old index),
    * leaving unrelated rows alone. `onlyId` limits it to one row, reverted only
    * while it still exists (a move must not resurrect a since-deleted row).
    */
   function checkpoint(onlyId?: string): () => () => void {
      const before = store.schema();
      return () => {
         const after = store.schema();
         if (!before || !after || before === after) {
            return () => undefined;
         }
         const reverts = COLLECTIONS.map((k) => {
            const prev = before[k] as Row[];
            const done = after[k] as Row[];
            const doneById = new Map(done.map((r) => [r.id, r]));
            const rows =
               prev === done
                  ? []
                  : prev
                       .map((row, index) => ({ row, index }))
                       .filter(
                          ({ row }) =>
                             doneById.get(row.id) !== row && (!onlyId || (row.id === onlyId && doneById.has(row.id)))
                       );
            return { k, rows };
         }).filter((r) => r.rows.length);
         return () =>
            setSchema((s) => {
               let next = s;
               for (const { k, rows } of reverts) {
                  const cur = [...(next[k] as Row[])];
                  for (const { row, index } of rows) {
                     const at = cur.findIndex((r) => r.id === row.id);
                     if (at >= 0) cur[at] = row;
                     else if (!onlyId && !failedCreates.has(row.id)) cur.splice(Math.min(index, cur.length), 0, row);
                  }
                  next = { ...next, [k]: cur };
               }
               return next;
            });
      };
   }

   function notifyFailure(what: string): void {
      snackBar.open(`Couldn't ${what}; the change was reverted.`, 'Dismiss', { duration: 5000 });
   }

   /**
    * Apply `apply` locally now, then persist through the entity's queue. On
    * failure the local change is rolled back and the user told; resolves to
    * `{ value }` on success, `null` on failure.
    */
   async function optimistic<T>(
      queueKey: string,
      apply: () => void,
      persist: () => Promise<T>,
      what: string
   ): Promise<{ value: T } | null> {
      const seal = checkpoint();
      apply();
      const rollback = seal();
      try {
         return { value: await enqueue(queueKey, () => runSave(persist)) };
      } catch {
         rollback();
         notifyFailure(what);
         return null;
      }
   }

   /**
    * Optimistic create under a client-chosen id (perf P3.2): `insert` shows the row now and
    * the create request queues under `queueKey`, so follow-up edits and deletes of the row
    * line up behind it. When the server answers and nothing newer is pending for the row,
    * `reconcile` swaps in the server's copy; when it refuses, the id joins `failedCreates`
    * (later rollbacks must not bring the row back), `remove` drops it and the user is told.
    */
   function createOptimistic<T extends { id: string }>(opts: {
      queueKey: string;
      section?: BatchSection;
      insert: () => void;
      remove: () => void;
      persist: () => Promise<T>;
      reconcile: (created: T) => void;
      what: string;
      id: string;
   }): void {
      opts.insert();
      void enqueue(opts.queueKey, () => runSave(opts.persist))
         .then((created) => {
            if (!queueSettling(opts.queueKey) || (opts.section && isStaged(opts.section, opts.id))) return;
            opts.reconcile(created);
         })
         .catch(() => {
            failedCreates.add(opts.id);
            opts.remove();
            notifyFailure(opts.what);
         });
   }

   /**
    * Send every pending debounced save now, before the store switches to another
    * project (perf round 2, PN-4): edits made just before a switch used to go out
    * after it, against the new project id, and were lost.
    */
   function flushAll(): void {
      for (const [key, handle] of [...timers]) {
         const fn = timerFns.get(key);
         clearTimeout(handle);
         timers.delete(key);
         timerFns.delete(key);
         fn?.();
      }
   }

   /** Send (instead of waiting out) pending debounced saves, e.g. before a delete. */
   function flushTimers(...keys: string[]): void {
      for (const key of ['batch', ...keys]) {
         const handle = timers.get(key);
         const fn = timerFns.get(key);
         if (handle && fn) {
            clearTimeout(handle);
            timers.delete(key);
            timerFns.delete(key);
            fn();
         }
      }
   }

   // Checkpoints for debounced saves, sealed when the save fires: a rejected
   // save restores the row to its state before the window's first local change.
   const debouncedCheckpoints = new Map<string, () => () => void>();

   /** Debounced optimistic save whose request is built (`take`) when the window closes. */
   function debouncedCommit(
      key: string,
      queueKey: string,
      rowId: string,
      take: () => () => Promise<unknown>,
      what: string,
      ms: number
   ): void {
      if (!debouncedCheckpoints.has(key)) {
         debouncedCheckpoints.set(key, checkpoint(rowId));
      }
      debounce(
         key,
         () => {
            const seal = debouncedCheckpoints.get(key);
            debouncedCheckpoints.delete(key);
            const rollback = seal ? seal() : () => undefined;
            const persist = take();
            void enqueue(queueKey, () => runSave(persist)).catch(() => {
               rollback();
               notifyFailure(what);
            });
         },
         ms
      );
   }

   // Field patches waiting out their debounce window, merged per row.
   const pendingPatches = new Map<string, Record<string, unknown>>();

   /**
    * Local-first edit: the caller has already applied `patch` to the local model
    * (or does so right after); rapid patches to the same row are merged and sent
    * as one request once edits pause. A rejected request restores the row.
    */
   function commitPatch<P extends object>(
      key: string,
      queueKey: string,
      rowId: string,
      patch: P,
      send: (merged: P) => Promise<unknown>,
      what: string,
      ms = 300
   ): void {
      pendingPatches.set(key, { ...(pendingPatches.get(key) ?? {}), ...patch });
      debouncedCommit(
         key,
         queueKey,
         rowId,
         () => {
            const merged = (pendingPatches.get(key) ?? {}) as P;
            pendingPatches.delete(key);
            return () => send(merged);
         },
         what,
         ms
      );
   }

   // ---- Staged batch ----
   // Moves and field edits are staged here, merged per row, and sent as ONE
   // atomic PATCH /projects/:id/batch once edits pause, so dragging a diagram
   // (its participants, messages, tables and shapes) is a single request. A
   // rejected batch restores every row it carried.
   const BATCH_SECTIONS: BatchSection[] = [
      'tables',
      'columns',
      'indexes',
      'elements',
      'diagrams',
      'lifelines',
      'messages',
      'relationships',
   ];
   const staged = new Map<BatchSection, Map<string, Record<string, unknown>>>(
      BATCH_SECTIONS.map((k) => [k, new Map()])
   );
   const stagedCheckpoints = new Map<string, () => () => void>();
   /** The project the staged rows belong to, captured when the first one was staged (PN-4). */
   let stagedProjectId: string | null = null;

   /** True while a row has edits staged but not yet sent. */
   function isStaged(section: BatchSection, id: string): boolean {
      return staged.get(section)!.has(id);
   }

   /**
    * Stage a patch for a row. Call BEFORE applying it locally (checkpoints the row).
    * Columns and indexes live inside their table: pass the table id as `ownerId` so a
    * rejected batch restores that table row.
    */
   function stage(section: BatchSection, id: string, patch: object, ms = 400, ownerId = id): void {
      const ck = `${section}:${id}`;
      if (!stagedCheckpoints.has(ck)) {
         stagedCheckpoints.set(ck, checkpoint(ownerId));
      }
      const rows = staged.get(section)!;
      const prev = rows.get(id) ?? {};
      rows.set(
         id,
         section === 'elements' ? mergeElementPatches(prev, patch as Record<string, unknown>) : { ...prev, ...patch }
      );
      stagedProjectId ??= store.projectId();
      debounce('batch', flushBatch, ms);
   }

   /** `keepalive`: the page may be closing, send it so the browser finishes it anyway. */
   function flushBatch(keepalive = false): void {
      const projectId = stagedProjectId ?? store.projectId();
      stagedProjectId = null;
      const body: BatchUpdateDto = {};
      let count = 0;
      for (const section of BATCH_SECTIONS) {
         const rows = staged.get(section)!;
         if (rows.size) {
            (body as Record<string, unknown>)[section] = [...rows].map(([id, p]) => ({ id, ...p }));
            count += rows.size;
            rows.clear();
         }
      }
      const rollbacks = [...stagedCheckpoints.values()].map((seal) => seal());
      stagedCheckpoints.clear();
      if (!count || !projectId) {
         return;
      }
      const send = keepalive
         ? () => projectsApi.batchKeepalive(projectId, body)
         : () => firstValueFrom(projectsApi.batch(projectId, body));
      void enqueue('batch', () => runSave(send)).catch(() => {
         rollbacks.forEach((rollback) => rollback());
         notifyFailure('save your changes');
      });
   }

   // ---- Multi-delete as one request (perf round 2, PN-3) ----
   // Deleting a selection used to send one DELETE per item, one after another. Deletes
   // queued back to back now join a group that goes out as ONE `PATCH /batch { deletes }`
   // when the first of them reaches the head of the write chain; the others just wait
   // for it. Each item keeps its own optimistic apply, rollback and history entry. If
   // the batch is refused (it is all-or-nothing), every item falls back to its own
   // DELETE, which is exactly what happened before.
   interface DeleteGroup {
      projectId: string;
      ids: Map<DeleteSection, string[]>;
      keys: Set<string>;
      open: boolean;
      sending: Promise<boolean> | null;
   }
   let deleteGroup: DeleteGroup | null = null;

   /**
    * The persist function for one row's delete, under queue key `queueKey`: joins the
    * open delete group (call it right before `optimistic(queueKey, ...)`).
    */
   function deleteVia(
      section: DeleteSection,
      id: string,
      queueKey: string,
      single: () => Promise<unknown>
   ): () => Promise<unknown> {
      const projectId = store.projectId();
      if (!projectId) return single;
      if (!deleteGroup?.open || deleteGroup.projectId !== projectId) {
         deleteGroup = { projectId, ids: new Map(), keys: new Set(), open: true, sending: null };
      }
      const group = deleteGroup;
      group.ids.set(section, [...(group.ids.get(section) ?? []), id]);
      group.keys.add(queueKey);
      return async () => {
         group.open = false;
         if (deleteGroup === group) deleteGroup = null;
         group.sending ??= sendDeleteGroup(group);
         if (!(await group.sending)) return single();
         return undefined;
      };
   }

   async function sendDeleteGroup(group: DeleteGroup): Promise<boolean> {
      let total = 0;
      for (const ids of group.ids.values()) total += ids.length;
      if (total < 2) return false; // One row: its own DELETE, as before.
      try {
         await firstValueFrom(projectsApi.batch(group.projectId, { deletes: Object.fromEntries(group.ids) }));
         return true;
      } catch {
         return false;
      }
   }

   // ---- Leaving the page (perf round 2, PN-4) ----
   // Moves and field edits wait up to 400 ms in the staged batch; closing the tab in that
   // window used to lose them. Hiding or closing the page sends them at once as a
   // keepalive request (which the browser completes after the page is gone), and the
   // other debounced saves go out too. If ordinary requests are still in flight when
   // the page is closed, the browser asks before leaving (not on desktop, where Electron
   // would silently refuse to close the window).
   function sendBeforeLeaving(): void {
      const handle = timers.get('batch');
      if (handle) {
         clearTimeout(handle);
         timers.delete('batch');
         timerFns.delete('batch');
         flushBatch(true);
      }
      flushAll();
   }
   if (typeof document !== 'undefined') {
      const onHidden = (): void => {
         if (document.visibilityState === 'hidden') sendBeforeLeaving();
      };
      const onBeforeUnload = (event: BeforeUnloadEvent): void => {
         sendBeforeLeaving();
         if (hasUnsentWrites() && !isSandboxId(store.projectId())) event.preventDefault();
      };
      document.addEventListener('visibilitychange', onHidden);
      globalThis.addEventListener('pagehide', sendBeforeLeaving);
      if (!runtimeConfig.desktop) globalThis.addEventListener('beforeunload', onBeforeUnload);
      inject(DestroyRef).onDestroy(() => {
         document.removeEventListener('visibilitychange', onHidden);
         globalThis.removeEventListener('pagehide', sendBeforeLeaving);
         globalThis.removeEventListener('beforeunload', onBeforeUnload);
      });
   }

   /** True while a write other than a keepalive batch has not reached the server. */
   function hasUnsentWrites(): boolean {
      return [...queueDepth.keys()].some((key) => key !== 'batch') || timers.size > 0;
   }

   function patchTableLocal(tableId: string, patch: UpdateTableDto): void {
      stage('tables', tableId, patch);
      mapTable(tableId, (t) => ({ ...t, ...(patch as Partial<TableModel>) }));
   }

   function patchDiagramLocal(diagramId: string, patch: UpdateSequenceDiagramDto): void {
      stage('diagrams', diagramId, patch);
      mapDiagram(diagramId, (d) => ({ ...d, ...(patch as Partial<SequenceDiagramModel>) }));
   }

   return {
      debounce,
      flushAll,
      flushTimers,
      settled,
      hasPendingWrites,
      runSave,
      enqueue,
      deleteVia,
      queueSettling,
      failedCreates,
      checkpoint,
      notifyFailure,
      optimistic,
      createOptimistic,
      commitPatch,
      stage,
      isStaged,
      patchTableLocal,
      patchDiagramLocal,
   };
}

export type SaveQueue = ReturnType<typeof createSaveQueue>;

/** Adds `_queue`, the shared write queue (see `createSaveQueue`). */
export function withProjectSaveQueue() {
   return signalStoreFeature(
      { state: type<ProjectState>(), props: type<{ _api: ProjectApis; _schema: SchemaWriter }>() },
      withProps((store) => ({ _queue: createSaveQueue(store) }))
   );
}
