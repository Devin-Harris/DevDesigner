import { DestroyRef, inject } from '@angular/core';
import { patchState, signalStoreFeature, type, withMethods } from '@ngrx/signals';
import { firstValueFrom } from 'rxjs';
import { type SchemaModel, type ViewportModel, type SlideTheme } from '@devdesigner/shared';
import type { ProjectState } from '../models/project-state.model';
import { isSandboxId } from '../../../../../core/sandbox/sandbox-backend.service';
import { readSavedViewport, saveViewport } from '../viewport-storage';
import { DEFAULT_VIEWPORT } from './project-state.feature';
import type { ProjectInternals } from './project-internals';

/** How long pan/zoom must settle before it is written to this browser's storage. */
const VIEWPORT_SAVE_MS = 1000;

/** The view slots for a freshly loaded project: this browser's last view of it, else the server's. */
function viewSlotsOf(projectId: string, schema: SchemaModel): Pick<ProjectState, 'viewport' | 'home' | 'customThemes'> {
   return {
      viewport: (!isSandboxId(projectId) && readSavedViewport(projectId)) || schema.viewport || DEFAULT_VIEWPORT,
      home: schema.home ?? null,
      customThemes: schema.themes ?? [],
   };
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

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
         const { projectsApi, shareLinksApi, shareSession } = store._api;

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

         return {
            async load(projectId: string): Promise<void> {
               // Pending saves go out for the project they were made in, and its
               // undo steps don't follow us into this one (PN-4, PR-5).
               store._queue.flushAll();
               store._history.reset();
               // Owner/anonymous-open load: never carry a share token from a prior visit.
               shareSession.setToken(null);
               patchState(store, {
                  loading: true,
                  error: null,
                  projectId,
                  shared: false,
                  selectedTableIds: [],
                  selectedRelationshipIds: [],
               });
               try {
                  const graph = await firstValueFrom(projectsApi.getGraph(projectId));
                  patchState(store, {
                     schema: graph.schema,
                     ...viewSlotsOf(projectId, graph.schema),
                     accessMode: graph.accessLevel,
                     loading: false,
                  });
               } catch (err) {
                  patchState(store, { loading: false, error: messageOf(err), schema: null });
               }
            },

            /** Open a project from a /shared/:token link (no account). */
            async loadShared(token: string): Promise<void> {
               store._queue.flushAll();
               store._history.reset();
               shareSession.setToken(token);
               patchState(store, {
                  loading: true,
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
                  });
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
