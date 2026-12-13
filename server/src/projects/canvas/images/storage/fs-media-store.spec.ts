import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FsMediaStore } from './fs-media-store';

describe('FsMediaStore put verification (perf round 2, PS-11)', () => {
  let dir: string;
  let store: FsMediaStore;
  const data = Buffer.from('hello media');
  const sha = createHash('sha256').update(data).digest('hex');

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dd-media-put-'));
    store = new FsMediaStore(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('stores bytes under a caller-computed hash, checked by size', async () => {
    await store.put(sha, data, { verify: 'size' });
    expect(await store.read(sha)).toEqual(data);
    // Idempotent: a second put of the same bytes keeps the file.
    await store.put(sha, data, { verify: 'size' });
    expect(await store.size(sha)).toBe(data.length);
  });

  it('rewrites a truncated file even when verifying by size', async () => {
    await store.put(sha, data, { verify: 'size' });
    const path = (store as unknown as { pathOf(h: string): string }).pathOf(sha);
    writeFileSync(path, data.subarray(0, 3));
    await store.put(sha, data, { verify: 'size' });
    expect(await store.read(sha)).toEqual(data);
  });

  it('still refuses bytes that do not match their name by default', async () => {
    await expect(store.put(sha, Buffer.from('other'))).rejects.toThrow(/do not match/);
  });
});
