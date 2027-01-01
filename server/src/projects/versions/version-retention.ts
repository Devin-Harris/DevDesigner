import type { ProjectVersionKind } from '@devdesigner/shared';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

export interface RetainedVersion {
  id: string;
  kind: ProjectVersionKind;
  createdAt: number;
  /** Compressed content. */
  bytes: number;
  files: ReadonlyArray<{ sha256: string; byteSize: number }>;
}

/**
 * Which versions to drop: everything from the last day stays, then one an hour for a week, one a
 * day after that until `days`. Named ones stay whatever their age. Past `maxBytes` (content plus
 * the media files only versions may still need) the oldest unnamed ones go first.
 */
export function versionsToDrop(
  versions: readonly RetainedVersion[],
  now: number,
  { days, maxBytes }: { days: number; maxBytes: number },
): string[] {
  const drop: string[] = [];
  const taken = new Set<string>();
  const files = new Set<string>();
  let bytes = 0;
  // Newest first, so each slot keeps its latest state.
  for (const v of [...versions].sort((a, b) => b.createdAt - a.createdAt)) {
    const size = v.bytes + v.files.reduce((sum, f) => sum + (files.has(f.sha256) ? 0 : f.byteSize), 0);
    if (v.kind !== 'named') {
      const age = now - v.createdAt;
      const slot = age < DAY ? null : age < 7 * DAY ? `h${Math.floor(v.createdAt / HOUR)}` : `d${Math.floor(v.createdAt / DAY)}`;
      if (age >= days * DAY || (slot && taken.has(slot)) || (maxBytes > 0 && bytes + size > maxBytes)) {
        drop.push(v.id);
        continue;
      }
      if (slot) taken.add(slot);
    }
    bytes += size;
    for (const f of v.files) files.add(f.sha256);
  }
  return drop;
}
