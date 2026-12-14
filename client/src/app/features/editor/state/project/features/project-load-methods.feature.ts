import { DestroyRef, effect, inject, untracked } from '@angular/core';
import { patchState, signalStoreFeature, type, withMethods } from '@ngrx/signals';
import { firstValueFrom } from 'rxjs';
import { type ProjectGraphResponse, type SchemaModel, type ViewportModel, type SlideTheme } from '@devdesigner/shared';
import type { ProjectState } from '../models/project-state.model';
import { isSandboxId } from '../../../../../core/sandbox/sandbox-backend.service';
import { GraphCacheService } from '../../../../../core/cache/graph-cache.service';
import { readSavedViewport, saveViewport } from '../viewport-storage';
import { DEFAULT_VIEWPORT } from './project-state.feature';
import type { ProjectInternals } from './project-internals';

/** How long pan/zoom must settle before it is written to this browser's storage. */
const VIEWPORT_SAVE_MS = 1000;
/** Edits reach this browser's cached copy of the graph at most this often (and on pagehide). */
const GRAPH_CACHE_WRITE_MS = 30_000;

/** The view slots for a freshly loaded project: this browser's last view of it, else the server's. */
function viewSlotsOf(projectId: string, schema: SchemaModel): Pick<ProjectState, 'viewport' | 'home' | 'customThemes'> {
   return {
      viewport: (!isSandboxId(projectId) && readSavedViewport(projectId)) || schema.viewport || DEFAULT_VIEWPORT,
      home: schema.home ?? null,
      customThemes: schema.themes ?? [],
   };
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The HTTP status of a failed request, or 0 (network down, or not an HTTP error). */
function statusOf(err: unknown): number {
   const status = err && typeof err === 'object' && 'status' in err ? (err as { status: unknown }).status : 0;
   return typeof status === 'number' ? status : 0;
}

/** Run when the browser is idle (or soon, where it can't tell). */
function whenIdle(fn: () => void): void {
   const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
      .requestIdleCallback;
   if (ric) ric(fn, { timeout: 5000 });
   else setTimeout(fn, 200);
}

function messageOf(err: unknown): string {
   if (err && typeof err === 'object' && 'message' in err) {
      return String((err as { message: unknown }).message);
   }
   return 'Something went wrong.';
}

/** Load (owner or share link), the shared home view and theme library, and the personal viewport. */
export function withProjectLoadMethods() {
   return signalStoreFeature(
      type<ProjectInternals>(),
      withMethods((store) => {
         const { debounce, runSave, enqueue, notifyFailure } = store._queue;
         const { projectsApi, shareLinksApi, shareSession, snackBar } = store._api;
         const graphCache = inject(GraphCacheService);

         /**
          * This browser's copy of the open project (perf round 2, RP4.2): the graph as loaded,
          * then the edits made since, written on idle at most every 30 s and on pagehide. The
          * summary and access come from the last server answer; nothing shared or stale is kept.
          */
         let loadedGraph: ProjectGraphResponse | null = null;
         let cacheTimer: ReturnType<typeof setTimeout> | null = null;
         function graphToCache(): ProjectGraphResponse | null {
            const id = store.projectId();
            const schema = store.schema();
            if (!id || !schema || !loadedGraph || loadedGraph.project.id !== id) return null;
            if (store.shared() || store.stale() || store.loading()) return null;
            return {
               project: loadedGraph.project,
               accessLevel: store.accessMode(),
               schema: { ...schema, home: store.home(), themes: store.customThemes() },
            };
         }
         function flushGraphCache(): void {
            if (cacheTimer) clearTimeout(cacheTimer);
            cacheTimer = null;
            // Untracked: load() runs inside the editor's effect, which must not come to
            // depend on the schema (it would reload on every change).
            const graph = untracked(graphToCache);
            if (graph) void graphCache.write(graph.project.id, graph);
         }
         effect(() => {
            store.schema();
            store.home();
            store.customThemes();
            if (cacheTimer || !untracked(graphToCache)) return;
            cacheTimer = setTimeout(() => {
               cacheTimer = null;
               whenIdle(flushGraphCache);
            }, GRAPH_CACHE_WRITE_MS);
         });
         globalThis.addEventListener?.('pagehide', flushGraphCache);
         inject(DestroyRef).onDestroy(() => {
            globalThis.removeEventListener?.('pagehide', flushGraphCache);
            if (cacheTimer) clearTimeout(cacheTimer);
         });

         /** The last pan/zoom not yet written to this browser's storage. */
         let pendingViewport: { projectId: string; viewport: ViewportModel } | null = null;
         function flushViewport(): void {
            if (!pendingViewport) return;
            saveViewport(pendingViewport.projectId, pendingViewport.viewport);
            pendingViewport = null;
         }
         // Leaving the page mid-debounce still keeps the view.
         globalThis.addEventListener?.('pagehide', flushViewport);
         inject(DestroyRef).onDestroy(() => globalThis.removeEventListener?.('pagehide', flushViewport));

         const methods = {
            async load(projectId: string): Promise<void> {
               // Pending saves go out for the project they were made in, and its
               // undo steps don't follow us into this one (PN-4, PR-5).
               store._queue.flushAll();
               store._history.reset();
               flushGraphCache();
               loadedGraph = null;
               // Owner/anonymous-open load: never carry a share token from a prior visit.
               shareSession.setToken(null);
               patchState(store, {
                  loading: true,
                  stale: false,
                  error: null,
                  projectId,
                  shared: false,
                  selectedTableIds: [],
                  selectedRelationshipIds: [],
               });
               const network = firstValueFrom(projectsApi.getGraph(projectId));
               // This browser's last copy paints at once, read-only, until the server's
               // copy replaces it (perf round 2, RP4.2). It never wins over a later answer.
               void graphCache.read(projectId).then((cached) => {
                  if (!cached || !store.loading() || store.projectId() !== projectId || store.shared()) return;
                  patchState(store, {
                     schema: cached.schema,
                     ...viewSlotsOf(projectId, cached.schema),
                     accessMode: cached.accessLevel,
                     loading: false,
                     stale: true,
                  });
               });
               try {
                  const graph = await network;
                  if (store.projectId() !== projectId || store.shared()) return; // another load took over
                  if (store.stale()) {
                     // The cached copy is on screen: keep the view the user may have moved
                     // to; an unchanged home view or theme library keeps its objects.
                     const home = graph.schema.home ?? null;
                     const themes = graph.schema.themes ?? [];
                     patchState(store, {
                        schema: graph.schema,
                        ...(sameJson(home, store.home()) ? {} : { home }),
                        ...(sameJson(themes, store.customThemes()) ? {} : { customThemes: themes }),
                        accessMode: graph.accessLevel,
                        loading: false,
                        stale: false,
                     });
                  } else {
                     patchState(store, {
                        schema: graph.schema,
                        ...viewSlotsOf(projectId, graph.schema),
                        accessMode: graph.accessLevel,
                        loading: false,
                     });
                  }
                  loadedGraph = graph;
                  whenIdle(() => {
                     if (loadedGraph === graph) void graphCache.write(projectId, graph);
                  });
               } catch (err) {
                  if (store.projectId() !== projectId || store.shared()) return;
                  const status = statusOf(err);
                  // Gone, or no longer this user's to open: forget this browser's copy too.
                  const refused = status === 401 || status === 403 || status === 404;
                  if (refused) void graphCache.remove(projectId);
                  if (store.stale() && !refused) {
                     // Server unreachable: keep showing the cached copy, read-only.
                     patchState(store, { loading: false });
                     snackBar
                        .open("Can't reach the server: showing this browser's last copy, read-only.", 'Retry', {
                           duration: 10_000,
                        })
                        .onAction()
                        .subscribe(() => {
                           if (store.projectId() === projectId && store.stale()) void methods.load(projectId);
                        });
                     return;
                  }
                  patchState(store, { loading: false, stale: false, error: messageOf(err), schema: null });
               }
            },

            /** Open a project from a /shared/:token link (no account). */
            async loadShared(token: string): Promise<void> {
               store._queue.flushAll();
               store._history.reset();
               flushGraphCache();
               loadedGraph = null;
               shareSession.setToken(token);
               patchState(store, {
                  loading: true,
                  stale: false,
                  error: null,
                  shared: true,
                  projectId: null,
                  selectedTableIds: [],
                  selectedRelationshipIds: [],
               });
               try {
                  const graph = await firstValueFrom(shareLinksApi.getShared(token));
                  patchState(store, {
                     projectId: graph.project.id,
                     schema: graph.schema,
                     ...viewSlotsOf(graph.project.id, graph.schema),
                     accessMode: graph.accessLevel,
                     loading: false,
                  });
               } catch (err) {
                  patchState(store, { loading: false, error: messageOf(err), schema: null });
               }
            },

            /**
             * Re-read the open project after the realtime socket reconnected with a revision
             * this tab hadn't seen (perf round 2, PN-5): changes made while it was down never
             * arrived. Pending saves go out first and are awaited, so the server's copy holds
             * them; the request revalidates with the cached ETag (a 304 when nothing changed).
             * If the user edits again before the answer comes, the answer is dropped (their
             * write would be overwritten); the next reconnect or remote change catches up.
             */
            async resync(): Promise<void> {
               const projectId = store.projectId();
               if (!projectId || store.loading() || !store.schema()) return;
               const token = store.shared() ? shareSession.token() : null;
               store._queue.flushAll();
               await store._queue.settled();
               try {
                  const graph = await firstValueFrom(
                     token ? shareLinksApi.getShared(token) : projectsApi.getGraph(projectId)
                  );
                  if (store.projectId() !== projectId || store._queue.hasPendingWrites()) return;
                  // The shared home view and theme library ride in the graph; the viewport is
                  // personal. Unchanged ones keep their current objects: the deck's layout
                  // check reads a new theme array as an edit and would save it back.
                  const home = graph.schema.home ?? null;
                  const themes = graph.schema.themes ?? [];
                  patchState(store, {
                     schema: graph.schema,
                     ...(sameJson(home, store.home()) ? {} : { home }),
                     ...(sameJson(themes, store.customThemes()) ? {} : { customThemes: themes }),
                     ...(graph.accessLevel === store.accessMode() ? {} : { accessMode: graph.accessLevel }),
                     ...(store.stale() ? { stale: false } : {}),
                  });
                  if (!store.shared()) loadedGraph = graph;
               } catch {
                  // Offline again or refused: the next reconnect tries again.
               }
            },

            /** Replace the project's custom theme library (shared with collaborators). */
            async setCustomThemes(themes: SlideTheme[]): Promise<void> {
               const projectId = store.projectId();
               if (!projectId) {
                  return;
               }
               const before = store.customThemes();
               patchState(store, { customThemes: themes });
               try {
                  await enqueue('themes', () =>
                     runSave(() => firstValueFrom(projectsApi.updateThemes(projectId, { themes })))
                  );
               } catch {
                  // Roll back unless a newer library replaced it meanwhile.
                  if (store.customThemes() === themes) patchState(store, { customThemes: before });
                  notifyFailure('save the themes');
               }
            },

            /**
             * Add or replace (by id) and drop records of the theme library. Only these go to
             * the server, which merges them into what it stores, so a collaborator saving
             * other records at the same time keeps theirs (perf round 2, PN-9).
             */
            async patchCustomThemes(upsert: SlideTheme[], remove: string[] = []): Promise<void> {
               const projectId = store.projectId();
               if (!projectId) {
                  return;
               }
               const before = store.customThemes();
               const next = mergeThemes(before, upsert, remove);
               patchState(store, { customThemes: next });
               try {
                  await enqueue('themes', () =>
                     runSave(() => firstValueFrom(projectsApi.patchThemes(projectId, { upsert, remove })))
                  );
               } catch {
                  if (store.customThemes() === next) patchState(store, { customThemes: before });
                  notifyFailure('save the themes');
               }
            },

            /** Save (or clear, with null) the shared home view that reset-view returns to. */
            async setHome(home: ViewportModel | null): Promise<void> {
               const projectId = store.projectId();
               if (!projectId) {
                  return;
               }
               const before = store.home();
               patchState(store, { home });
               try {
                  await enqueue('home', () =>
                     runSave(() => firstValueFrom(projectsApi.updateHome(projectId, { home })))
                  );
               } catch {
                  if (store.home() === home) patchState(store, { home: before });
                  notifyFailure('save the home view');
               }
            },

            /**
             * Pan/zoom. Personal view state: remembered in this browser per project (debounced),
             * never sent to the server. Guide sandboxes keep it in their local stand-in backend.
             */
            setViewport(x: number, y: number, zoom: number): void {
               const viewport = { x, y, zoom };
               patchState(store, { viewport });
               const projectId = store.projectId();
               if (!projectId || !store.schema()) {
                  return;
               }
               if (isSandboxId(projectId)) {
                  debounce('viewport', () => {
                     void runSave(() =>
                        firstValueFrom(projectsApi.updateViewport(projectId, { viewportX: x, viewportY: y, zoom }))
                     );
                  });
                  return;
               }
               pendingViewport = { projectId, viewport };
               debounce('viewport', flushViewport, VIEWPORT_SAVE_MS);
            },
         };
         return methods;
      })
   );
}

/** Upsert by id (in place; new records last) and drop `remove`: the server's merge. */
function mergeThemes(current: readonly SlideTheme[], upsert: readonly SlideTheme[], remove: readonly string[]): SlideTheme[] {
   const replaced = new Map(upsert.filter((t) => t.id).map((t) => [t.id, t]));
   const drop = new Set(remove);
   const out: SlideTheme[] = [];
   for (const t of current) {
      if (t.id && drop.has(t.id)) continue;
      const next = t.id ? replaced.get(t.id) : undefined;
      out.push(next ?? t);
      if (next) replaced.delete(t.id);
   }
   for (const t of upsert) if (!t.id || replaced.has(t.id)) out.push(t);
   return out;
}
