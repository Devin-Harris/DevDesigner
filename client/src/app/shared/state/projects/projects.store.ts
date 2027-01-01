import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import { rxMethod } from '@ngrx/signals/rxjs-interop';
import { catchError, firstValueFrom, of, pipe, switchMap, tap } from 'rxjs';
import type { CreateProjectDto, ProjectSummary, UpdateProjectDto } from '@devdesigner/shared';
import { ProjectsApiService } from '../../services/projects-api.service';
import { GraphCacheService } from '../../../core/cache/graph-cache.service';

/** `description` the guide's sandbox projects carry (see features/guide). */
export const GUIDE_SANDBOX_MARK = 'dd-guide-sandbox';

/**
 * Workspace state: the project list plus the current selection, search term, and archived
 * filter. Mutations go through the granular ProjectsApiService and update local
 * state optimistically so the grid stays responsive (BUILD_INSTRUCTIONS.md
 * sections 8.1 and 8.4).
 */
interface ProjectsState {
   projects: ProjectSummary[];
   loading: boolean;
   error: string | null;
   search: string;
   showArchived: boolean;
   selectedId: string | null;
   /** Deleted projects that can still be restored, last deleted first. */
   trash: ProjectSummary[];
   /** Days the trash keeps them. 0: this server has none, deleting is final. */
   trashDays: number;
}

const initialState: ProjectsState = {
   projects: [],
   loading: false,
   error: null,
   search: '',
   showArchived: false,
   selectedId: null,
   trash: [],
   trashDays: 0,
};

/** The order the server lists projects in. */
const lastEditedFirst = (a: ProjectSummary, b: ProjectSummary): number => b.updatedAt.localeCompare(a.updatedAt);

function errorMessage(err: unknown): string {
   if (err && typeof err === 'object' && 'message' in err) {
      return String((err as { message: unknown }).message);
   }
   return 'Something went wrong. Please try again.';
}

export const ProjectsStore = signalStore(
   { providedIn: 'root' },
   withState(initialState),
   withComputed(({ projects, search, selectedId }) => ({
      /** Projects filtered by the current search term. */
      visibleProjects: computed(() => {
         const term = search().trim().toLowerCase();
         return projects().filter((p) => {
            if (!term) {
               return true;
            }
            return p.name.toLowerCase().includes(term) || (p.description ?? '').toLowerCase().includes(term);
         });
      }),
      /** The currently open/selected project, for the top-bar breadcrumb. */
      selected: computed(() => projects().find((p) => p.id === selectedId()) ?? null),
   })),
   withMethods((store, service = inject(ProjectsApiService)) => ({
      /**
       * Re-read the list without the loading state (the cards stay up): the Projects
       * dialog calls it on open so changed revisions rebuild their thumbnails. Errors
       * are ignored; the list on screen stays.
       */
      async refreshQuietly(): Promise<void> {
         try {
            const projects = await firstValueFrom(service.list(store.showArchived()));
            patchState(store, { projects: projects.filter((p) => p.description !== GUIDE_SANDBOX_MARK) });
         } catch {
            // Keep what's shown.
         }
      },
      /** What is in the trash (nothing, and 0 days, on a server without one). */
      async loadTrash(): Promise<void> {
         try {
            const { days, projects } = await firstValueFrom(service.trash());
            patchState(store, { trash: projects.filter((p) => p.description !== GUIDE_SANDBOX_MARK), trashDays: days });
         } catch {
            patchState(store, { trash: [], trashDays: 0 });
         }
      },
      /** Load projects for the current archived filter. Call with no argument. */
      loadProjects: rxMethod<void>(
         pipe(
            tap(() => patchState(store, { loading: true, error: null })),
            switchMap(() =>
               service.list(store.showArchived()).pipe(
                  tap((projects) =>
                     patchState(store, {
                        // Guide sandboxes are private scratch copies; keep them out of the list.
                        projects: projects.filter((p) => p.description !== GUIDE_SANDBOX_MARK),
                        loading: false,
                     })
                  ),
                  catchError((err) => {
                     patchState(store, { loading: false, error: errorMessage(err) });
                     return of([] as ProjectSummary[]);
                  })
               )
            )
         )
      ),
   })),
   withMethods((store, service = inject(ProjectsApiService), graphCache = inject(GraphCacheService)) => ({
      setSearch(search: string): void {
         patchState(store, { search });
      },

      select(selectedId: string | null): void {
         patchState(store, { selectedId });
      },

      toggleArchived(): void {
         patchState(store, { showArchived: !store.showArchived() });
         store.loadProjects();
      },

      async create(dto: CreateProjectDto): Promise<ProjectSummary> {
         const created = await firstValueFrom(service.create(dto));
         // A new project is not archived; only surface it in the active view.
         if (!store.showArchived()) {
            patchState(store, { projects: [created, ...store.projects()] });
         }
         return created;
      },

      /** Create a project from a parsed export file; it lands in the active list. */
      async importProject(file: unknown): Promise<ProjectSummary> {
         const created = await firstValueFrom(service.import(file));
         if (!store.showArchived()) {
            patchState(store, { projects: [created, ...store.projects()] });
         }
         return created;
      },

      /** Fetch the portable snapshot for a project (the caller saves it to disk). */
      exportProject(id: string) {
         return firstValueFrom(service.export(id));
      },

      async rename(id: string, dto: UpdateProjectDto): Promise<void> {
         const updated = await firstValueFrom(service.update(id, dto));
         patchState(store, {
            projects: store.projects().map((p) => (p.id === id ? updated : p)),
         });
      },

      async duplicate(id: string): Promise<void> {
         const copy = await firstValueFrom(service.duplicate(id));
         if (copy.archived === store.showArchived()) {
            patchState(store, { projects: [copy, ...store.projects()] });
         }
      },

      async setArchived(id: string, archived: boolean): Promise<void> {
         await firstValueFrom(service.update(id, { archived }));
         // Toggling archived moves the project out of the current filtered view.
         patchState(store, {
            projects: store.projects().filter((p) => p.id !== id),
         });
      },

      async remove(id: string): Promise<void> {
         await firstValueFrom(service.remove(id));
         void graphCache.remove(id);
         patchState(store, {
            projects: store.projects().filter((p) => p.id !== id),
            selectedId: store.selectedId() === id ? null : store.selectedId(),
         });
      },

      /** Take a project back out of the trash. */
      async restore(id: string): Promise<ProjectSummary> {
         const project = await firstValueFrom(service.restoreFromTrash(id));
         patchState(store, {
            trash: store.trash().filter((p) => p.id !== id),
            ...(project.archived === store.showArchived() && !store.projects().some((p) => p.id === id)
               ? { projects: [project, ...store.projects()].sort(lastEditedFirst) }
               : {}),
         });
         return project;
      },

      async purge(id: string): Promise<void> {
         await firstValueFrom(service.purge(id));
         patchState(store, { trash: store.trash().filter((p) => p.id !== id) });
      },

      async emptyTrash(): Promise<void> {
         await firstValueFrom(service.emptyTrash());
         patchState(store, { trash: [] });
      },
   }))
);
