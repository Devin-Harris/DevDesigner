import { Injectable, inject } from '@angular/core';
import { SessionScope } from '../auth/session-scope.service';
import { isSandboxId } from '../sandbox/sandbox-backend.service';
import { ProjectCache, cacheUserKey } from './graph-cache';
import { currentBuild, lazy } from './graph-cache.service';
import { PREVIEW_CACHE_DB, openIdbCache } from './idb-graph-cache.backend';

/** A project's finished card preview, and what it was drawn from. */
export interface ProjectPreview {
   projectId: string;
   revision: number;
   dark: boolean;
   /** Null for a project with nothing on it. */
   svg: string | null;
}

const MAX_BYTES = 60 * 1024 * 1024;
const MAX_ENTRY_BYTES = 6 * 1024 * 1024;

/**
 * The previews on the Projects screen, kept between visits: drawing one takes the project's
 * whole graph and its pictures. Same privacy rules as the graph cache (see GraphCache), but
 * used on desktop too, where the saving is the same.
 */
@Injectable({ providedIn: 'root' })
export class PreviewCacheService {
   private readonly scope = inject(SessionScope);
   private readonly cache = new ProjectCache<ProjectPreview>(
      lazy(() => openIdbCache<ProjectPreview>(PREVIEW_CACHE_DB)),
      currentBuild(),
      {
         maxBytes: MAX_BYTES,
         maxEntryBytes: MAX_ENTRY_BYTES,
         belongs: (preview, projectId) => preview?.projectId === projectId,
      }
   );
   private hashed: { userId: string; key: Promise<string> } | null = null;

   async read(projectId: string, revision: number, dark: boolean): Promise<ProjectPreview | null> {
      const key = await this.userKey(projectId);
      const kept = key ? await this.cache.read(key, projectId) : null;
      return kept?.revision === revision && kept.dark === dark ? kept : null;
   }

   async write(preview: ProjectPreview): Promise<void> {
      const key = await this.userKey(preview.projectId);
      if (key) await this.cache.write(key, preview.projectId, preview);
   }

   private userKey(projectId: string): Promise<string> | null {
      const userId = this.scope.userId();
      if (!userId || isSandboxId(projectId)) return null;
      if (this.hashed?.userId !== userId) this.hashed = { userId, key: cacheUserKey(userId) };
      return this.hashed.key;
   }
}
