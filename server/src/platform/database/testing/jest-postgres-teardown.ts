/** Stops what jest-postgres-setup started. */
export default async function teardown(): Promise<void> {
  const { ddPostgres } = globalThis as { ddPostgres?: Array<{ stop(): Promise<void> }> };
  await Promise.all((ddPostgres ?? []).map((server) => server.stop()));
}
