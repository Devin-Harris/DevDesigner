import { computed, DestroyRef, Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { AddSyncRemoteDto, MergeChoice, MergeConflict, UpdateSyncRemoteDto, ProjectExportFile, ProjectSummary, SyncDefaultRemoteResponse, SyncLinkResponse, SyncLinkResult, SyncRemoteResponse } from '@devdesigner/shared';
import { ApiClientService } from '../http/api-client.service';
import { runtimeConfig } from '../config/runtime-config';

/** How often link states (live / offline / conflict) are re-read while the window is visible. */
const POLL_MS = 5_000;
/** Longest wait between polls after failures (perf round 2, PN-13). */
const MAX_POLL_MS = 60_000;

/** Same JSON = same value: a poll that found nothing new notifies no one. */
function sameJson<T>(a: T, b: T): boolean {
   return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Desktop server-backed projects: the servers this install uses and which projects
 * live on one. The local server forwards edits, relays changes and reconnects on its
 * own; this reads its state for the UI and drives the user's choices. Inert on the web.
 */
@Injectable({ providedIn: 'root' })
export class SyncService {
   private readonly api = inject(ApiClientService);

   readonly enabled = runtimeConfig.desktop;
   readonly remotes$ = signal<SyncRemoteResponse[]>([], { equal: sameJson });
   /** The hosted server this build offers ready-made (null when the build has none). */
   readonly defaultRemote$ = signal<SyncDefaultRemoteResponse | null>(null, { equal: sameJson });
   private readonly linkList = signal<SyncLinkResponse[]>([], { equal: sameJson });
   readonly links$ = computed(() => new Map(this.linkList().map((l) => [l.projectId, l])));
   private timer: ReturnType<typeof setTimeout> | null = null;
   private failures = 0;
   private destroyed = false;

   /**
    * Perf round 2, PN-13: link states are polled only while the window is visible and a
    * server is set up (no server, no links to watch), one endpoint per poll, with backoff
    * after failures. Servers and the default server change only through this service,
    * which re-reads everything after each change, and when the window comes back.
    */
   constructor() {
      if (!this.enabled) return;
      const onVisible = (): void => {
         if (document.visibilityState === 'visible') void this.refresh().catch(() => undefined);
      };
      document.addEventListener('visibilitychange', onVisible);
      inject(DestroyRef).onDestroy(() => {
         this.destroyed = true;
         if (this.timer) clearTimeout(this.timer);
         document.removeEventListener('visibilitychange', onVisible);
      });
      void this.refresh()
         .catch(() => undefined)
         .finally(() => this.schedule());
   }

   private schedule(): void {
      if (this.destroyed) return;
      const delay = Math.min(POLL_MS * 2 ** this.failures, MAX_POLL_MS);
      this.timer = setTimeout(() => void this.poll().finally(() => this.schedule()), delay);
   }

   private async poll(): Promise<void> {
      if (document.visibilityState === 'hidden' || this.remotes$().length === 0) return;
      try {
         this.linkList.set(await firstValueFrom(this.api.get<SyncLinkResponse[]>('/sync/links')));
         this.failures = 0;
      } catch {
         this.failures = Math.min(this.failures + 1, 4);
      }
   }

   async refresh(): Promise<void> {
      if (!this.enabled) return;
      const [remotes, links, defaultRemote] = await Promise.all([
         firstValueFrom(this.api.get<SyncRemoteResponse[]>('/sync/remotes')),
         firstValueFrom(this.api.get<SyncLinkResponse[]>('/sync/links')),
         firstValueFrom(this.api.get<SyncDefaultRemoteResponse | null>('/sync/default-remote')),
      ]);
      this.remotes$.set(remotes);
      this.defaultRemote$.set(defaultRemote);
      this.linkList.set(links);
   }

   /** The project's page in the server's web app (API base minus /api). */
   /** Display name of each remote, by id. */
   readonly remoteNames$ = computed(() => new Map(this.remotes$().map((r) => [r.id, r.name] as const)));
   /** Web address of each linked project on its server, by project id. */
   readonly webUrls$ = computed(() => {
      const remotes = new Map(this.remotes$().map((r) => [r.id, r] as const));
      const out = new Map<string, string>();
      for (const [projectId, link] of this.links$()) {
         const remote = remotes.get(link.remoteId);
         if (remote) out.set(projectId, `${remote.url.replace(/\/api\/?$/, '')}/projects/${encodeURIComponent(projectId)}`);
      }
      return out;
   });

   webUrlOf(projectId: string): string | null {
      const link = this.links$().get(projectId);
      const remote = link && this.remotes$().find((r) => r.id === link.remoteId);
      if (!remote) return null;
      return `${remote.url.replace(/\/api\/?$/, '')}/projects/${encodeURIComponent(projectId)}`;
   }

   remoteName(remoteId: string): string {
      return this.remotes$().find((r) => r.id === remoteId)?.name ?? 'the server';
   }

   async addRemote(dto: AddSyncRemoteDto): Promise<void> {
      await firstValueFrom(this.api.post<SyncRemoteResponse>('/sync/remotes', dto));
      await this.refresh();
   }

   async updateRemote(remoteId: string, dto: UpdateSyncRemoteDto): Promise<void> {
      await firstValueFrom(this.api.patch<SyncRemoteResponse>(`/sync/remotes/${remoteId}`, dto));
      await this.refresh();
   }

   async removeRemote(remoteId: string): Promise<void> {
      await firstValueFrom(this.api.delete<void>(`/sync/remotes/${remoteId}`));
      await this.refresh();
   }

   remoteProjects(remoteId: string): Promise<ProjectSummary[]> {
      return firstValueFrom(this.api.get<ProjectSummary[]>(`/sync/remotes/${remoteId}/projects`));
   }

   /** Move a local project to a server; returns its new id (the server's). */
   async publish(projectId: string, remoteId: string): Promise<string> {
      const result = await firstValueFrom(this.api.post<SyncLinkResult>('/sync/links', { projectId, remoteId }));
      await this.refresh();
      return result.projectId;
   }

   /** Download a server project (it stays on the server); returns its id here (the same). */
   async clone(remoteId: string, remoteProjectId: string): Promise<string> {
      const result = await firstValueFrom(this.api.post<SyncLinkResult>('/sync/clone', { remoteId, remoteProjectId }));
      await this.refresh();
      return result.projectId;
   }

   async syncNow(projectId: string): Promise<SyncLinkResponse> {
      const { link } = await firstValueFrom(this.api.post<SyncLinkResult>(`/sync/links/${projectId}/sync`, {}));
      await this.refresh();
      return link;
   }

   /** The server's current version of a project, to compare with this computer's. */
   serverVersion(projectId: string): Promise<ProjectExportFile> {
      return firstValueFrom(this.api.get<ProjectExportFile>(`/sync/links/${projectId}/server-version`));
   }

   /** Items changed both here and on the server (what a merge has to ask about). */
   mergePreview(projectId: string): Promise<{ canMerge: boolean; conflicts: MergeConflict[] }> {
      return firstValueFrom(
         this.api.get<{ canMerge: boolean; conflicts: MergeConflict[] }>(`/sync/links/${projectId}/merge-preview`)
      );
   }

   async resolve(
      projectId: string,
      keep: 'server' | 'mine' | 'merge',
      choices: Record<string, MergeChoice> = {}
   ): Promise<SyncLinkResponse> {
      const { link } = await firstValueFrom(
         this.api.post<SyncLinkResult>(`/sync/links/${projectId}/resolve`, { keep, choices })
      );
      await this.refresh();
      return link;
   }

   /** Live editing + background syncing on, or off (edits stay here until "Sync now"). */
   async setAutoSync(projectId: string, autoSync: boolean): Promise<SyncLinkResponse> {
      const { link } = await firstValueFrom(this.api.patch<SyncLinkResult>(`/sync/links/${projectId}`, { autoSync }));
      await this.refresh();
      return link;
   }

   async unlink(projectId: string): Promise<void> {
      await firstValueFrom(this.api.delete<void>(`/sync/links/${projectId}`));
      await this.refresh();
   }
}
