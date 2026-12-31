import { DataSource, type DataSourceOptions } from 'typeorm';
import { createDataSource } from '../create-data-source';
import { postgresOptions } from '../postgres';

const ALL: DataSourceOptions['entities'] = [__dirname + '/../../../**/*.entity.ts'];

/**
 * An empty database with the entities' schema: SQLite in memory, or PostgreSQL when the suite runs
 * against it (`npm run test:postgres`, one server per test worker).
 */
export async function openTestDatabase(entities: DataSourceOptions['entities'] = ALL): Promise<DataSource> {
  const ports = process.env.TEST_POSTGRES_PORTS?.split(',');
  if (!ports) {
    const ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities, synchronize: true });
    return ds.initialize();
  }
  const port = ports[(Number(process.env.JEST_WORKER_ID ?? 1) - 1) % ports.length];
  const ds = createDataSource({
    ...postgresOptions({
      DATABASE_URL: `postgres://postgres@127.0.0.1:${port}/postgres`,
      // One connection: code that leaves its transaction by accident stops here instead of in production.
      DATABASE_POOL_SIZE: '1',
    } as NodeJS.ProcessEnv),
    entities,
    migrations: [],
  } as DataSourceOptions);
  await ds.initialize();
  await ds.query('DROP SCHEMA public CASCADE');
  await ds.query('CREATE SCHEMA public');
  await ds.synchronize();
  return ds;
}

export const testingPostgres = (): boolean => !!process.env.TEST_POSTGRES_PORTS;
