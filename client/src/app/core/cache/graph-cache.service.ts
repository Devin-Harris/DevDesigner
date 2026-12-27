import { Injectable, inject } from '@angular/core';
import type { ProjectGraphResponse } from '@devdesigner/shared';
import { SessionScope } from '../auth/session-scope.service';
import { runtimeConfig } from '../config/runtime-config';
import { isSandboxId } from '../sandbox/sandbox-backend.service';
import { GraphCache, cacheUserKey } from './graph-cache';
import { openIdbGraphCache } from './idb-graph-cache.backend';

/**
 * The running build, from the hashed name of its main bundle (`main-ABC123.js`): a new
 * deploy drops every cached graph, since its shapes may have changed. Dev builds share 'dev'.
 */
export function currentBuild(): string {
   const scripts = globalThis.document?.querySelectorAll?.('script[src]') ?? [];
   for (const s of Array.from(scripts)) {
      const name = (s.getAttribute('src') ?? '').split('/').pop() ?? '';
      if (/^main[-.]/.test(name)) return name;
   }
   return 'dev';
}

/**
 * This browser's copies of the signed-in user's project graphs (perf round 2, RP4.2; see
 * GraphCache). Everything is a no-op without a signed-in user, for sandbox projects, and
 * on desktop.
 */
@Injectable({ providedIn: 'root' })
export class GraphCacheService {
   private readonly scope = inject(SessionScope);
   private readonly cache = new GraphCache(lazy(openIdbGraphCache), currentBuild());
   private hashed: { userId: string; key: Promise<string> } | null = null;

   read(projectId: string): Promise<ProjectGraphResponse | null> {
      const key = this.userKey(projectId);
      return key ? key.then((k) => this.cache.read(k, projectId)) : Promise.resolve(null);
   }

   write(projectId: string, graph: ProjectGraphResponse): Promise<void> {
      const key = this.userKey(projectId);
      return key ? key.then((k) => this.cache.write(k, projectId, graph)) : Promise.resolve();
   }

   remove(projectId: string): Promise<void> {
      const key = this.userKey(projectId);
      return key ? key.then((k) => this.cache.remove(k, projectId)) : Promise.resolve();
   }

   private userKey(projectId: string): Promise<string> | null {
      const userId = this.scope.userId();
      if (!userId || runtimeConfig.desktop || isSandboxId(projectId)) return null;
      if (this.hashed?.userId !== userId) this.hashed = { userId, key: cacheUserKey(userId) };
      return this.hashed.key;
   }
}

/** Open the database on first use, once. */
export function lazy<T>(open: () => Promise<T>): () => Promise<T> {
   let opened: Promise<T> | null = null;
   return () => (opened ??= open());
}
