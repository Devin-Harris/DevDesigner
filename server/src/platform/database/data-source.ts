import { DataSourceOptions } from 'typeorm';
import { createDataSource } from './create-data-source';
import { isPostgresUrl, postgresOptions } from './postgres';
import { ENTITIES, MIGRATIONS } from './schema-files';
import { TypeOrmLogger } from './typeorm-logger';

/** How often `PRAGMA optimize` runs on the open connection. */
const OPTIMIZE_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * TypeORM datasource options for the application database: SQLite, or PostgreSQL when
 * `DATABASE_URL` names one (docs/postgres.md).
 *
 * Entities and migrations are registered here as feature modules land (User,
 * Project, Table, Column, Relationship, Note, ShareLink). Prefer real columns
 * over JSON blobs and configure cascading deletes at the entity relations
 * (see BUILD_INSTRUCTIONS.md section 4.1).
 */
export function buildDataSourceOptions(env: NodeJS.ProcessEnv = process.env): DataSourceOptions {
  const shared = {
    // Entities are added per feature module; glob keeps registration automatic.
    entities: ENTITIES,
    // 'query' only feeds the per-request statement counter (RP0.2); nothing is logged.
    logging: env.LOG_LEVEL === 'debug' ? ['error', 'warn', 'query'] : ['error', 'warn'],
    logger: new TypeOrmLogger(),
    maxQueryExecutionTime: Number(env.SLOW_QUERY_MS ?? 200) || undefined,
  } satisfies Partial<DataSourceOptions>;
  // The desktop app is always its own file, whatever else the computer has set up.
  if (isPostgresUrl(env.DATABASE_URL) && env.DESKTOP !== 'true') return { ...postgresOptions(env), ...shared, migrationsRun: true };

  const migrationsRun = env.DATABASE_MIGRATIONS_RUN === 'true';
  return {
    type: 'better-sqlite3',
    database: env.DATABASE_PATH ?? 'devdesigner.sqlite',
    ...shared,
    // DATABASE_MIGRATIONS_RUN (desktop): schema comes only from the compiled baseline +
    // follow-up migrations next to this file. Otherwise the legacy root patches (CLI only).
    migrations: migrationsRun
      ? MIGRATIONS
      : [__dirname + '/../../../migrations/*{.ts,.js}'],
    migrationsRun,
    synchronize: !migrationsRun && env.DATABASE_SYNCHRONIZE === 'true',
    // WAL lets reads run alongside a write and makes each small write transaction cheap
    // (no full fsync per commit with synchronous=NORMAL, which is still crash-safe in WAL).
    enableWAL: true,
    prepareDatabase: (db: { pragma: (sql: string) => unknown }) => {
      db.pragma('synchronous = NORMAL');
      db.pragma('busy_timeout = 5000');
      db.pragma('cache_size = -32000');
      db.pragma('temp_store = MEMORY');
      // Perf round 2, PS-15: cap the WAL file left after checkpoints (64 MB) and read
      // through a memory map (256 MB) instead of copying pages into the heap.
      db.pragma('journal_size_limit = 67108864');
      db.pragma('mmap_size = 268435456');
      // Keep planner statistics fresh: once at open (bounded work), then every 6 h,
      // as SQLite recommends for long-lived connections.
      db.pragma('optimize = 0x10002');
      setInterval(() => {
        try {
          db.pragma('optimize');
        } catch {
          // closed or busy: next time
        }
      }, OPTIMIZE_INTERVAL_MS).unref();
    },
  };
}

/** CLI datasource for running `typeorm migration:*` commands. */
export const AppDataSource = createDataSource(buildDataSourceOptions());
