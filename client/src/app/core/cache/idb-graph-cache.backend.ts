import type { CacheBackend, CacheIndexEntry, CachedEntry, GraphCacheBackend } from './graph-cache';

/** The IndexedDB database behind the graph cache; sign-out deletes it (forgetUserState). */
export const GRAPH_CACHE_DB = 'dd-cache';
/** The one behind the Projects screen's previews (PreviewCacheService), deleted along with it. */
export const PREVIEW_CACHE_DB = 'dd-previews';
const VERSION = 1;
const GRAPHS = 'graphs';
const INDEX = 'graphIndex';
const META = 'meta';
const OWNER = 'owner';

function request<T>(req: IDBRequest<T>): Promise<T> {
   return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
   });
}

function done(tx: IDBTransaction): Promise<void> {
   return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
   });
}

export const openIdbGraphCache = (): Promise<GraphCacheBackend | null> => openIdbCache(GRAPH_CACHE_DB);

/** Opens a cache database, or resolves to null where IndexedDB is missing or refused. */
export function openIdbCache<T>(name: string): Promise<CacheBackend<T> | null> {
   const idb = globalThis.indexedDB;
   if (!idb) return Promise.resolve(null);
   return new Promise((resolve) => {
      let req: IDBOpenDBRequest;
      try {
         req = idb.open(name, VERSION);
      } catch {
         resolve(null);
         return;
      }
      req.onupgradeneeded = () => {
         const db = req.result;
         if (!db.objectStoreNames.contains(GRAPHS)) db.createObjectStore(GRAPHS, { keyPath: 'key' });
         if (!db.objectStoreNames.contains(INDEX)) db.createObjectStore(INDEX, { keyPath: 'key' });
         if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
      req.onsuccess = () => {
         const db = req.result;
         // Another tab deleting the database (sign-out) must not wait on this one.
         db.onversionchange = () => db.close();
         resolve(backendOf(db));
      };
   });
}

function backendOf<T>(db: IDBDatabase): CacheBackend<T> {
   return {
      get: (key) => request(db.transaction(GRAPHS).objectStore(GRAPHS).get(key) as IDBRequest<CachedEntry<T> | undefined>),
      async put(entry: CachedEntry<T>, index: CacheIndexEntry) {
         const tx = db.transaction([GRAPHS, INDEX], 'readwrite');
         tx.objectStore(GRAPHS).put(entry);
         tx.objectStore(INDEX).put(index);
         await done(tx);
      },
      async touch(index: CacheIndexEntry) {
         const tx = db.transaction(INDEX, 'readwrite');
         tx.objectStore(INDEX).put(index);
         await done(tx);
      },
      async delete(keys: string[]) {
         const tx = db.transaction([GRAPHS, INDEX], 'readwrite');
         for (const key of keys) {
            tx.objectStore(GRAPHS).delete(key);
            tx.objectStore(INDEX).delete(key);
         }
         await done(tx);
      },
      index: () => request(db.transaction(INDEX).objectStore(INDEX).getAll() as IDBRequest<CacheIndexEntry[]>),
      owner: () => request(db.transaction(META).objectStore(META).get(OWNER) as IDBRequest<string | undefined>),
      async reset(owner: string) {
         const tx = db.transaction([GRAPHS, INDEX, META], 'readwrite');
         tx.objectStore(GRAPHS).clear();
         tx.objectStore(INDEX).clear();
         tx.objectStore(META).put(owner, OWNER);
         await done(tx);
      },
   };
}

/**
 * Delete the caches (sign-out, account delete). Resolves once they are gone or refused,
 * or after a second (open copies in other tabs close on `versionchange`); never rejects.
 */
export async function deleteGraphCache(timeoutMs = 1000): Promise<void> {
   await Promise.all([GRAPH_CACHE_DB, PREVIEW_CACHE_DB].map((name) => deleteDatabase(name, timeoutMs)));
}

function deleteDatabase(name: string, timeoutMs: number): Promise<void> {
   return new Promise((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      const finish = (): void => {
         clearTimeout(timer);
         resolve();
      };
      try {
         const idb = globalThis.indexedDB;
         if (!idb) return finish();
         const req = idb.deleteDatabase(name);
         req.onsuccess = finish;
         req.onerror = finish;
      } catch {
         finish();
      }
   });
}
