import type { DataSourceOptions } from 'typeorm';

/**
 * Where TypeORM finds the entities and the migrations: globs, so a new file registers itself.
 *
 * The desktop build bundles the server into one file, where there are no files left to find;
 * desktop/scripts/bundle.mjs replaces this module there with direct imports of the same files.
 */
export const ENTITIES: NonNullable<DataSourceOptions['entities']> = [__dirname + '/../../**/*.entity{.ts,.js}'];
export const MIGRATIONS: NonNullable<DataSourceOptions['migrations']> = [__dirname + '/migrations/*{.ts,.js}'];
/** PostgreSQL has its own: the ones above are written for SQLite. */
export const POSTGRES_MIGRATIONS: NonNullable<DataSourceOptions['migrations']> = [
  __dirname + '/postgres-migrations/*{.ts,.js}',
];
