import type { EntityManager } from 'typeorm';
import { ProjectThemesEntity } from './project-themes.entity';

/**
 * Reads and writes of a project's theme library (`project_themes`, perf round 2, PS-2).
 *
 * `projects.themesJson` is the old home. Boot moves it over ({@link moveLegacyThemes})
 * and nothing writes it any more, so a non-null value there can only come from an
 * older server instance still running during a deploy: it is the newer copy and wins
 * on read. Writes clear it.
 */
export async function readThemesJson(m: EntityManager, projectId: string): Promise<string | null> {
  const rows = (await m.query(
    'SELECT p."themesJson" AS legacy, t."themesJson" AS moved FROM projects p ' +
      'LEFT JOIN project_themes t ON t."projectId" = p.id WHERE p.id = ?',
    [projectId],
  )) as Array<{ legacy: string | null; moved: string | null }>;
  return rows[0]?.legacy ?? rows[0]?.moved ?? null;
}

/** Replace a project's theme library (null = none). */
export async function writeThemesJson(m: EntityManager, projectId: string, json: string | null): Promise<void> {
  if (json === null) {
    await m.delete(ProjectThemesEntity, { projectId });
  } else {
    await m.upsert(ProjectThemesEntity, { projectId, themesJson: json }, ['projectId']);
  }
  // Matches no row (and rewrites nothing) once the column is empty, which is the norm.
  await m.query('UPDATE projects SET "themesJson" = NULL WHERE id = ? AND "themesJson" IS NOT NULL', [projectId]);
}

/** Move every theme library still in `projects.themesJson` to `project_themes`. Idempotent. */
export async function moveLegacyThemes(m: EntityManager): Promise<number> {
  const pending = (await m.query(
    'SELECT COUNT(*) AS n FROM projects WHERE "themesJson" IS NOT NULL',
  )) as Array<{ n: number }>;
  const n = Number(pending[0]?.n ?? 0);
  if (!n) return 0;
  await m.transaction(async (tx) => {
    await tx.query(
      'INSERT OR REPLACE INTO project_themes ("projectId", "themesJson") ' +
        'SELECT id, "themesJson" FROM projects WHERE "themesJson" IS NOT NULL',
    );
    await tx.query('UPDATE projects SET "themesJson" = NULL WHERE "themesJson" IS NOT NULL');
  });
  return n;
}
