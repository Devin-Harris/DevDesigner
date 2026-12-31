import type { ProjectVersionSummary } from '@devdesigner/shared';

export interface VersionRow {
   version: ProjectVersionSummary;
   /** The name it was given, else the time it was recorded. */
   title: string;
   /** "14:32 · 12 tables, 3 slides" */
   detail: string;
}

export interface VersionDay {
   label: string;
   rows: VersionRow[];
}

const time = (date: Date): string => date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** "12 tables, 40 items, 3 slides" */
export function contentsOf(v: Pick<ProjectVersionSummary, 'tables' | 'elements' | 'slides' | 'sequences'>): string {
   const parts = [
      count(v.slides, 'slide'),
      count(v.tables, 'table'),
      count(v.sequences, 'sequence'),
      count(v.elements, 'item'),
   ].filter(Boolean);
   return parts.length ? parts.join(', ') : 'Empty';
}

function count(n: number, what: string): string {
   return n ? `${n} ${what}${n === 1 ? '' : 's'}` : '';
}

/** "Today", "Yesterday", "Monday 28 December" */
export function dayLabel(date: Date, now: Date): string {
   const midnight = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
   const days = Math.round((midnight(now) - midnight(date)) / (24 * 60 * 60_000));
   if (days <= 0) return 'Today';
   if (days === 1) return 'Yesterday';
   return date.toLocaleDateString(undefined, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
   });
}

/** The history as shown: newest first, under the day it was recorded. */
export function versionDays(versions: readonly ProjectVersionSummary[], now: Date): VersionDay[] {
   const days: VersionDay[] = [];
   for (const version of versions) {
      const date = new Date(version.createdAt);
      const label = dayLabel(date, now);
      if (days.at(-1)?.label !== label) days.push({ label, rows: [] });
      const contents = contentsOf(version);
      days.at(-1)?.rows.push({
         version,
         title: version.name ?? time(date),
         detail: [version.name ? time(date) : '', version.kind === 'restore' ? 'Before going back' : '', contents]
            .filter(Boolean)
            .join(' · '),
      });
   }
   return days;
}
