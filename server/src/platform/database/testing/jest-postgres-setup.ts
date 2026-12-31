import { startPostgres } from './postgres-server';

type Servers = Array<Awaited<ReturnType<typeof startPostgres>>>;

/** One PostgreSQL per test worker, for `npm run test:postgres`; stopped by jest-postgres-teardown. */
export default async function setup(config: { maxWorkers: number }): Promise<void> {
  const servers = await Promise.all(Array.from({ length: config.maxWorkers }, () => startPostgres()));
  process.env.TEST_POSTGRES_PORTS = servers.map((s) => s.port).join(',');
  (globalThis as { ddPostgres?: Servers }).ddPostgres = servers;
}
