import type { ProjectGraphResponse } from '@devdesigner/shared';
import {
   GRAPH_CACHE_MAX_BYTES,
   GRAPH_CACHE_MAX_ENTRY_BYTES,
   GraphCache,
   cacheUserKey,
   type CacheIndexEntry,
   type CachedGraph,
   type GraphCacheBackend,
} from './graph-cache';

/** An in-memory stand-in for the IndexedDB backend. */
function memoryBackend() {
   const graphs = new Map<string, CachedGraph>();
   const index = new Map<string, CacheIndexEntry>();
   let owner: string | undefined;
   const backend: GraphCacheBackend = {
      get: async (key) => graphs.get(key),
      put: async (entry, meta) => {
         graphs.set(entry.key, entry);
         index.set(meta.key, meta);
      },
      touch: async (meta) => {
         index.set(meta.key, meta);
      },
      delete: async (keys) => {
         for (const k of keys) {
            graphs.delete(k);
            index.delete(k);
         }
      },
      index: async () => [...index.values()],
      owner: async () => owner,
      reset: async (next) => {
         graphs.clear();
         index.clear();
         owner = next;
      },
   };
   return { backend, graphs, index };
}

const graph = (id: string, pad = 0): ProjectGraphResponse =>
   ({
      project: { id },
      accessLevel: 'OWNER',
      schema: { tables: [], pad: 'x'.repeat(pad) },
   }) as unknown as ProjectGraphResponse;

describe('GraphCache (perf round 2, RP4.2)', () => {
   it('gives back what it kept, per user and project', async () => {
      const { backend } = memoryBackend();
      const cache = new GraphCache(async () => backend, 'b1');
      await cache.write('u1', 'p1', graph('p1'));
      expect(await cache.read('u1', 'p1')).toEqual(graph('p1'));
      expect(await cache.read('u1', 'p2')).toBeNull();
   });

   it("drops everything another user left when a new user uses it", async () => {
      const { backend, graphs } = memoryBackend();
      await new GraphCache(async () => backend, 'b1').write('u1', 'p1', graph('p1'));
      const next = new GraphCache(async () => backend, 'b1');
      expect(await next.read('u2', 'p1')).toBeNull();
      expect(graphs.size).toBe(0);
      expect(await next.read('u1', 'p1')).toBeNull();
   });

   it('drops a copy written by another build', async () => {
      const { backend, graphs } = memoryBackend();
      await new GraphCache(async () => backend, 'old').write('u1', 'p1', graph('p1'));
      expect(await new GraphCache(async () => backend, 'new').read('u1', 'p1')).toBeNull();
      expect(graphs.size).toBe(0);
   });

   it('skips a graph over the entry cap and evicts the least recently used past the total', async () => {
      const { backend, graphs } = memoryBackend();
      let now = 0;
      const cache = new GraphCache(async () => backend, 'b1', () => ++now);
      await cache.write('u1', 'huge', graph('huge', GRAPH_CACHE_MAX_ENTRY_BYTES));
      expect(graphs.size).toBe(0);

      // Each about 4 MB: 13 of them pass the 50 MB total.
      const each = (4 * 1024 * 1024) / 2;
      for (let i = 0; i < 12; i++) await cache.write('u1', `p${i}`, graph(`p${i}`, each));
      expect(graphs.size).toBe(12);
      await cache.read('u1', 'p0'); // p0 used again: p1 is now the oldest
      await cache.write('u1', 'p12', graph('p12', each));
      expect(graphs.has('u1:p1')).toBe(false);
      expect(graphs.has('u1:p0')).toBe(true);
      expect(graphs.has('u1:p12')).toBe(true);
      const total = [...(await backend.index())].reduce((a, e) => a + e.bytes, 0);
      expect(total).toBeLessThanOrEqual(GRAPH_CACHE_MAX_BYTES);
   });

   it('is a no-op without storage, and never throws', async () => {
      const none = new GraphCache(async () => null, 'b1');
      await expect(none.write('u1', 'p1', graph('p1'))).resolves.toBeUndefined();
      expect(await none.read('u1', 'p1')).toBeNull();
      const broken = new GraphCache(async () => {
         throw new Error('quota');
      }, 'b1');
      expect(await broken.read('u1', 'p1')).toBeNull();
      await expect(broken.write('u1', 'p1', graph('p1'))).resolves.toBeUndefined();
   });

   it('keys entries by a hash, not the user id', async () => {
      const key = await cacheUserKey('user-123');
      expect(key).not.toContain('user-123');
      expect(await cacheUserKey('user-123')).toBe(key);
   });
});
