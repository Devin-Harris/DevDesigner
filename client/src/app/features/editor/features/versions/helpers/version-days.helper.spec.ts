import type { ProjectVersionSummary } from '@devdesigner/shared';
import { contentsOf, dayLabel, versionDays } from './version-days.helper';

const now = new Date(2026, 5, 10, 9, 0);
const version = (id: string, date: Date, more: Partial<ProjectVersionSummary> = {}): ProjectVersionSummary => ({
   id,
   kind: 'auto',
   name: null,
   createdAt: date.toISOString(),
   tables: 0,
   elements: 0,
   slides: 0,
   sequences: 0,
   ...more,
});

describe('version history list', () => {
   it('says what a version holds', () => {
      expect(contentsOf(version('a', now, { tables: 1, elements: 2, slides: 12 }))).toBe('12 slides, 1 table, 2 items');
      expect(contentsOf(version('a', now))).toBe('Empty');
   });

   it('goes by calendar days, not by hours', () => {
      expect(dayLabel(new Date(2026, 5, 10, 0, 1), now)).toBe('Today');
      expect(dayLabel(new Date(2026, 5, 9, 23, 59), now)).toBe('Yesterday');
      expect(dayLabel(new Date(2026, 5, 9, 0, 0), now)).toBe('Yesterday');
      expect(dayLabel(new Date(2026, 5, 8, 23, 0), now)).toMatch(/8/);
      expect(dayLabel(new Date(2025, 11, 31), now)).toMatch(/2025/);
   });

   it('groups versions by day and leads with the name', () => {
      const days = versionDays(
         [
            version('a', new Date(2026, 5, 10, 8, 30), { name: 'Final', kind: 'named', tables: 2 }),
            version('b', new Date(2026, 5, 10, 8, 0), { kind: 'restore', tables: 2 }),
            version('c', new Date(2026, 5, 9, 8, 0)),
         ],
         now
      );
      expect(days.map((d) => [d.label, d.rows.length])).toEqual([
         ['Today', 2],
         ['Yesterday', 1],
      ]);
      expect(days[0].rows[0].title).toBe('Final');
      expect(days[0].rows[0].detail).toMatch(/8.30.* · 2 tables$/);
      expect(days[0].rows[1].detail).toBe('Before going back · 2 tables');
   });
});
