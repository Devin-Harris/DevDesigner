import { Injectable, inject } from '@angular/core';
import { catchError, firstValueFrom, Observable, shareReplay } from 'rxjs';
import {
   BATCH_RETURN_NONE,
   type BatchUpdateAck,
   type BatchUpdateDto,
   type CloneItemsDto,
   type CreateProjectDto,
   type ImportIntoProjectDto,
   type ImportIntoProjectResponse,
   type InsertContentDto,
   type PatchThemesDto,
   type ProjectExportFile,
   type ProjectGraphResponse,
   type ProjectSummary,
   type ProjectTrashResponse,
   type UpdateHomeDto,
   type UpdateThemesDto,
   type UpdateProjectDto,
   type UpdateViewportDto,
} from '@devdesigner/shared';
import { ApiClientService } from '../../core/http/api-client.service';
import { ShareSessionService } from '../../core/auth/share-session.service';
import { runtimeConfig } from '../../core/config/runtime-config';
import { isSandboxId } from '../../core/sandbox/sandbox.helpers';

/** A startup prefetch older than this is not used (the editor fetches afresh). */
const PREFETCH_MAX_AGE_MS = 15_000;

/** Browsers cap the bodies of all in-flight keepalive requests together at 64 KiB. */
const KEEPALIVE_MAX_BYTES = 60 * 1024;

/**
 * Data service for the Projects REST surface (BUILD_INSTRUCTIONS.md section 5).
 * Each method maps to a single granular endpoint; the workspace store owns state
 * and calls these. Payload/response shapes come from the shared package so client
 * and server stay in lockstep.
 */
@Injectable({ providedIn: 'root' })
export class ProjectsApiService {
   private readonly api = inject(ApiClientService);
   private readonly session = inject(ShareSessionService);
   /** The graph requested at startup, used once by the editor's first load (PN-2). */
   private prefetched: { id: string; at: number; graph: Observable<ProjectGraphResponse> } | null = null;

   /**
    * Start loading a project's graph before the editor exists (app startup knows the id
    * from the URL), so the request runs alongside the editor chunk and the project list
    * instead of after them. The next `getGraph(id)` takes it; a failed prefetch is retried.
    */
   prefetchGraph(id: string): void {
      const graph = this.api.get<ProjectGraphResponse>(`/projects/${id}`).pipe(shareReplay(1));
      graph.subscribe({ error: () => undefined });
      this.prefetched = { id, at: Date.now(), graph };
   }

   /** GET /projects?archived= : owner-scoped list (anonymous for now). */
   list(archived = false): Observable<ProjectSummary[]> {
      return this.api.get<ProjectSummary[]>(`/projects?archived=${archived}`);
   }

   /** GET /projects/guest-count : this browser's guest projects (signed in only). */
   guestCount(): Observable<{ count: number }> {
      return this.api.get<{ count: number }>('/projects/guest-count');
   }

   /** Move a guest id an older client kept in localStorage into the guest cookie (once). */
   adoptGuest(guestId: string): Observable<{ adopted: boolean }> {
      return this.api.post<{ adopted: boolean }>('/projects/adopt-guest', { guestId });
   }

   /** POST /projects/claim-guest : move this browser's guest projects into the account. */
   claimGuest(): Observable<{ count: number }> {
      return this.api.post<{ count: number }>('/projects/claim-guest', {});
   }

   /** POST /projects */
   create(dto: CreateProjectDto): Observable<ProjectSummary> {
      return this.api.post<ProjectSummary>('/projects', dto);
   }

   /** PATCH /projects/:id : rename / describe / archive. */
   update(id: string, dto: UpdateProjectDto): Observable<ProjectSummary> {
      return this.api.patch<ProjectSummary>(`/projects/${id}`, dto);
   }

   /** POST /projects/:id/duplicate : deep copy. */
   duplicate(id: string): Observable<ProjectSummary> {
      return this.api.post<ProjectSummary>(`/projects/${id}/duplicate`, {});
   }

   /** GET /projects/:id/export-file : portable snapshot to save as a file. */
   export(id: string): Observable<ProjectExportFile> {
      return this.api.get<ProjectExportFile>(`/projects/${id}/export-file`);
   }

   /** POST /projects/import : create a new project from an exported file. */
   import(file: unknown): Observable<ProjectSummary> {
      return this.api.post<ProjectSummary>('/projects/import', file);
   }

   /** POST /projects/:id/import-content : merge an export file into an existing project. */
   importInto(id: string, dto: ImportIntoProjectDto): Observable<ImportIntoProjectResponse> {
      return this.api.post<ImportIntoProjectResponse>(`/projects/${id}/import-content`, dto);
   }

   /** POST /projects/:id/insert-content : create rows under the ids they carry, in one transaction. */
   insertContent(id: string, dto: InsertContentDto): Observable<ImportIntoProjectResponse> {
      return this.api.post<ImportIntoProjectResponse>(`/projects/${id}/insert-content`, dto);
   }

   /** DELETE /projects/:id : into the trash. */
   remove(id: string): Observable<void> {
      return this.api.delete<void>(`/projects/${id}`);
   }

   /** GET /projects/trash : deleted projects that can still be restored. */
   trash(): Observable<ProjectTrashResponse> {
      return this.api.get<ProjectTrashResponse>('/projects/trash');
   }

   /** POST /projects/trash/:id/restore */
   restoreFromTrash(id: string): Observable<ProjectSummary> {
      return this.api.post<ProjectSummary>(`/projects/trash/${id}/restore`, {});
   }

   /** DELETE /projects/trash/:id : gone for good. */
   purge(id: string): Observable<void> {
      return this.api.delete<void>(`/projects/trash/${id}`);
   }

   /** DELETE /projects/trash : everything in it, for good. */
   emptyTrash(): Observable<void> {
      return this.api.delete<void>('/projects/trash');
   }

   /** GET /projects/:id : full project graph (schema + access level) for editor load. */
   getGraph(id: string): Observable<ProjectGraphResponse> {
      const pre = this.prefetched;
      this.prefetched = null;
      const fresh = this.api.get<ProjectGraphResponse>(`/projects/${id}`);
      if (pre && pre.id === id && Date.now() - pre.at < PREFETCH_MAX_AGE_MS) {
         return pre.graph.pipe(catchError(() => fresh));
      }
      return fresh;
   }

   /** PATCH /projects/:id/home : set or clear (null) the shared home view. */
   updateHome(id: string, dto: UpdateHomeDto): Observable<void> {
      return this.api.patch<void>(`/projects/${id}/home`, dto);
   }

   /** PATCH /projects/:id/themes : upsert and drop library records by id (the rest stay). */
   patchThemes(id: string, dto: PatchThemesDto): Observable<void> {
      return this.api.patch<void>(`/projects/${id}/themes`, dto);
   }

   /** PUT /projects/:id/themes : replace the project's custom theme library. */
   updateThemes(id: string, dto: UpdateThemesDto): Observable<void> {
      return this.api.put<void>(`/projects/${id}/themes`, dto);
   }

   /** PATCH /projects/:id/viewport : persist pan/zoom (debounced client-side). */
   updateViewport(id: string, dto: UpdateViewportDto): Observable<void> {
      return this.api.patch<void>(`/projects/${id}/viewport`, dto);
   }

   /**
    * Apply many row patches atomically (PATCH /projects/:id/batch). The store has already
    * applied them locally, so it asks for a small ack instead of every changed row.
    */
   batch(id: string, dto: BatchUpdateDto): Observable<BatchUpdateAck> {
      return this.api.patch<BatchUpdateAck>(`/projects/${id}/batch?return=${BATCH_RETURN_NONE}`, dto);
   }

   /**
    * `batch` as a `keepalive` fetch, which the browser finishes even if the page is
    * being closed (perf round 2, PN-4). Same headers as the interceptors add. Falls
    * back to the normal request for sandbox projects (served in memory) and for
    * bodies over the keepalive budget.
    */
   async batchKeepalive(id: string, dto: BatchUpdateDto): Promise<unknown> {
      const body = JSON.stringify(dto);
      if (
         isSandboxId(id) ||
         new TextEncoder().encode(body).length > KEEPALIVE_MAX_BYTES ||
         typeof fetch !== 'function'
      ) {
         return firstValueFrom(this.batch(id, dto));
      }
      const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
      const clientId = this.session.clientId();
      if (clientId) headers['X-Client-Id'] = clientId;
      const token = this.session.token();
      if (token) headers['X-Share-Token'] = token;
      let res: Response;
      try {
         res = await fetch(`${runtimeConfig.apiBaseUrl}/projects/${id}/batch?return=${BATCH_RETURN_NONE}`, {
            method: 'PATCH',
            headers,
            body,
            credentials: 'include',
            keepalive: true,
         });
      } catch {
         // Refused before reaching the server (e.g. a browser that will not preflight a
         // keepalive request): the ordinary request, which still works while the page lives.
         return firstValueFrom(this.batch(id, dto));
      }
      if (!res.ok) throw new Error(`Batch save failed (${res.status}).`);
      return null;
   }

   /** Copy rows under client-chosen ids in one transaction (POST /projects/:id/clone). */
   clone(id: string, dto: CloneItemsDto): Observable<BatchUpdateAck> {
      return this.api.post<BatchUpdateAck>(`/projects/${id}/clone?return=${BATCH_RETURN_NONE}`, dto);
   }
}
