import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { isPostgres } from '../database/create-data-source';
import { setRevisionStore, type RevisionStore } from '../http/project-revision';

interface Statement {
  get(...args: unknown[]): { revision: number } | undefined;
}
interface SqliteHandle {
  prepare(sql: string): Statement;
}

/**
 * Persists project revisions in `projects.revision` (perf P3.4). A bump runs one
 * synchronous `UPDATE ... RETURNING` on the better-sqlite3 handle (no await, so the
 * in-memory counter and the column never disagree), and also stamps `updatedAt`
 * so the Projects list orders by the last content change (perf S10).
 */
export function sqliteRevisionStore(db: SqliteHandle): RevisionStore {
  const read = db.prepare('SELECT revision FROM projects WHERE id = ?');
  const bump = db.prepare(
    "UPDATE projects SET revision = revision + 1, updatedAt = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE id = ? RETURNING revision",
  );
  return {
    read: (projectId) => read.get(projectId)?.revision,
    bump: (projectId) => bump.get(projectId)?.revision,
  };
}

/**
 * The same on PostgreSQL, where a statement cannot run synchronously: the known revisions are
 * loaded at boot, bumps count in memory and are written right behind, one statement per project
 * however many bumps came in meanwhile.
 */
export async function postgresRevisionStore(
  dataSource: DataSource,
): Promise<RevisionStore & { flush(): Promise<void> }> {
  const rows = await dataSource.query<Array<{ id: string; revision: number }>>('SELECT id, revision FROM projects');
  const known = new Map(rows.map((r) => [r.id, r.revision]));
  const unsaved = new Map<string, number>();
  let writing: Promise<void> | null = null;

  const write = async (): Promise<void> => {
    while (unsaved.size) {
      const batch = [...unsaved];
      unsaved.clear();
      for (const [id, revision] of batch) {
        await dataSource
          .query('UPDATE projects SET revision = GREATEST(revision, ?), updatedAt = now() WHERE id = ?', [revision, id])
          .catch(() => undefined); // The next bump carries a higher number.
      }
    }
    writing = null;
  };
  return {
    read: (projectId) => known.get(projectId) ?? 0,
    bump: (projectId) => {
      const next = (known.get(projectId) ?? 0) + 1;
      known.set(projectId, next);
      unsaved.set(projectId, next);
      // After the current tick, so a burst of bumps is one write.
      writing ??= Promise.resolve().then(write);
      return next;
    },
    flush: async () => {
      if (writing) await writing;
    },
  };
}

/** The store for this database; null when it cannot be used (no `projects.revision` yet). */
export async function openRevisionStore(dataSource: DataSource): Promise<(RevisionStore & { flush?(): Promise<void> }) | null> {
  if (isPostgres(dataSource)) return postgresRevisionStore(dataSource);
  const db = (dataSource.driver as unknown as { databaseConnection?: SqliteHandle }).databaseConnection;
  return dataSource.options.type === 'better-sqlite3' && db ? sqliteRevisionStore(db) : null;
}

/** Registers the revision store at boot (falls back to in-memory revisions). */
@Injectable()
export class ProjectRevisionStore implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ProjectRevisionStore.name);
  private flush: (() => Promise<void>) | undefined;

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async onModuleInit(): Promise<void> {
    try {
      const store = await openRevisionStore(this.dataSource);
      this.flush = store?.flush;
      setRevisionStore(store);
      if (!store) this.logger.warn('Project revisions are in memory only.');
    } catch (err) {
      // projects.revision missing (synchronize off and the migration not run yet).
      this.logger.warn(`Project revisions are in memory only: ${(err as Error).message}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.flush?.();
    setRevisionStore(null);
  }
}
