import type { ProjectGraphResponse } from '@devdesigner/shared';

/**
 * This browser's last copy of each project graph it opened (perf round 2, RP4.2): the
 * editor paints it at once, read-only, and the server's copy replaces it one round trip
 * later. A cached graph is only a paint hint, never the base for a write.
 *
 * Privacy (security round 2, RS3.5): entries are keyed by a hash of the signed-in user's
 * id, the whole cache is dropped when a different user uses it, and sign-out deletes the
 * database (forgetUserState). Share-link and sandbox projects are never cached, nor any
 * project on desktop (its API is on loopback).
 */

/** Entries are dropped past this total, least recently used first. */
export const GRAPH_CACHE_MAX_BYTES = 50 * 1024 * 1024;
/** A single graph larger than this is not cached. */
export const GRAPH_CACHE_MAX_ENTRY_BYTES = 10 * 1024 * 1024;

export interface CachedEntry<T> {
   key: string;
   /** The build that wrote it: another build drops it (its shapes may differ). */
   build: string;
   graph: T;
}
export type CachedGraph = CachedEntry<ProjectGraphResponse>;

export interface CacheIndexEntry {
   key: string;
   usedAt: number;
   bytes: number;
}

/** Storage under a cache: IndexedDB in the app, a Map in specs. */
export interface CacheBackend<T> {
   get(key: string): Promise<CachedEntry<T> | undefined>;
   put(entry: CachedEntry<T>, index: CacheIndexEntry): Promise<void>;
   touch(index: CacheIndexEntry): Promise<void>;
   delete(keys: string[]): Promise<void>;
   index(): Promise<CacheIndexEntry[]>;
   owner(): Promise<string | undefined>;
   /** Drop every entry and record the new owner, in one step. */
   reset(owner: string): Promise<void>;
}

export type GraphCacheBackend = CacheBackend<ProjectGraphResponse>;

export interface CacheLimits<T> {
   maxBytes: number;
   maxEntryBytes: number;
   /** Whether a stored value really is this project's (else it is dropped). */
   belongs(value: T, projectId: string): boolean;
}

/** One value per project for one user, with the privacy rules above. */
export class ProjectCache<T> {
   private ownerChecked: string | null = null;

   constructor(
      private readonly backend: () => Promise<CacheBackend<T> | null>,
      private readonly build: string,
      private readonly limits: CacheLimits<T>,
      private readonly now: () => number = Date.now
   ) {}

   /** What is cached of a project for this user, or null (never throws). */
   async read(userKey: string, projectId: string): Promise<T | null> {
      try {
         const db = await this.owned(userKey);
         if (!db) return null;
         const key = keyOf(userKey, projectId);
         const entry = await db.get(key);
         if (!entry) return null;
         if (entry.build !== this.build || !this.limits.belongs(entry.graph, projectId)) {
            await db.delete([key]);
            return null;
         }
         const meta = (await db.index()).find((e) => e.key === key);
         if (meta) await db.touch({ ...meta, usedAt: this.now() });
         return entry.graph;
      } catch {
         return null;
      }
   }

   /** Keep a value for next time, then evict the least recently used past the cap. */
   async write(userKey: string, projectId: string, graph: T): Promise<void> {
      try {
         const db = await this.owned(userKey);
         if (!db) return;
         const key = keyOf(userKey, projectId);
         const bytes = sizeOf(graph);
         if (bytes > this.limits.maxEntryBytes) {
            await db.delete([key]);
            return;
         }
         await db.put({ key, build: this.build, graph }, { key, usedAt: this.now(), bytes });
         const index = (await db.index()).sort((a, b) => b.usedAt - a.usedAt);
         let total = 0;
         const drop: string[] = [];
         for (const e of index) {
            total += e.bytes;
            if (total > this.limits.maxBytes && e.key !== key) drop.push(e.key);
         }
         if (drop.length) await db.delete(drop);
      } catch {
         // Quota, private mode or a closed database: the cache is optional.
      }
   }

   /** Forget one project (deleted, or no longer this user's to open). */
   async remove(userKey: string, projectId: string): Promise<void> {
      try {
         const db = await this.owned(userKey);
         await db?.delete([keyOf(userKey, projectId)]);
      } catch {
         // Optional cache.
      }
   }

   /** The backend, after dropping everything another user left in it. */
   private async owned(userKey: string): Promise<CacheBackend<T> | null> {
      const db = await this.backend();
      if (!db) return null;
      if (this.ownerChecked !== userKey) {
         if ((await db.owner()) !== userKey) await db.reset(userKey);
         this.ownerChecked = userKey;
      }
      return db;
   }
}

export class GraphCache extends ProjectCache<ProjectGraphResponse> {
   constructor(backend: () => Promise<GraphCacheBackend | null>, build: string, now?: () => number) {
      super(
         backend,
         build,
         {
            maxBytes: GRAPH_CACHE_MAX_BYTES,
            maxEntryBytes: GRAPH_CACHE_MAX_ENTRY_BYTES,
            belongs: (graph, projectId) => graph?.project?.id === projectId,
         },
         now
      );
   }
}

const keyOf = (userKey: string, projectId: string): string => `${userKey}:${projectId}`;

/** UTF-16 length of the JSON: close enough to what IndexedDB stores, for the caps. */
function sizeOf(graph: unknown): number {
   return JSON.stringify(graph).length * 2;
}

/**
 * A user id as stored in cache keys: a SHA-256 hash, so keys don't carry the id (an
 * FNV-1a hash where WebCrypto is missing, as on plain-http hosts).
 */
export async function cacheUserKey(userId: string): Promise<string> {
   const subtle = globalThis.crypto?.subtle;
   if (!subtle) return fnv1a(`dd-cache:${userId}`);
   const digest = await subtle.digest('SHA-256', new TextEncoder().encode(`dd-cache:${userId}`));
   return Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

function fnv1a(text: string): string {
   let a = 0x811c9dc5;
   let b = 0x01000193;
   for (let i = 0; i < text.length; i++) {
      a = Math.imul(a ^ text.charCodeAt(i), 0x01000193);
      b = Math.imul(b ^ text.charCodeAt(text.length - 1 - i), 0x01000193);
   }
   return `f${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}
