import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DataSource, type DataSourceOptions, type EntityMetadata } from 'typeorm';
import type { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { createDataSource, isPostgres } from './create-data-source';
import { isPostgresUrl, postgresOptions } from './postgres';
import { ENTITIES, MIGRATIONS } from './schema-files';

type Row = Record<string, unknown>;

export interface CopiedTable {
  table: string;
  rows: number;
  /** Rows left behind because what they belong to does not exist (SQLite may hold such leftovers). */
  orphans: number;
  /** Values PostgreSQL cannot hold: zero bytes taken out of text, fractions rounded in whole-number columns. */
  adjusted: number;
}

const BATCH = 100;
/** Rows of tables with file contents are read a few at a time: each may be many megabytes. */
const BLOB_BATCH = 4;
const WHOLE = new Set(['integer', 'int', 'smallint', 'bigint']);

/** Parents before the rows that point at them. */
function inDependencyOrder(entities: readonly EntityMetadata[]): EntityMetadata[] {
  const done = new Set<EntityMetadata>();
  const out: EntityMetadata[] = [];
  const visit = (entity: EntityMetadata): void => {
    if (done.has(entity)) return;
    done.add(entity);
    for (const key of entity.foreignKeys) visit(key.referencedEntityMetadata);
    out.push(entity);
  };
  entities.forEach(visit);
  return out;
}

export async function isEmptyDatabase(db: DataSource): Promise<boolean> {
  for (const { tableName } of db.entityMetadatas) {
    if ((await db.query<unknown[]>(`SELECT 1 FROM "${tableName}" LIMIT 1`)).length) return false;
  }
  return true;
}

/**
 * Copies everything from one application database to an empty one, in either direction between
 * SQLite and PostgreSQL. All or nothing: it is one transaction on the target. Tables and columns
 * the source does not have yet (an older release wrote it) are left at their defaults.
 */
export async function copyDatabase(from: DataSource, to: DataSource): Promise<CopiedTable[]> {
  if (!(await isEmptyDatabase(to))) throw new Error('The database to copy to already has data in it.');
  const report: CopiedTable[] = [];
  const runner = from.createQueryRunner();
  try {
    await to.transaction(async (tx) => {
      const copied = new Map<string, Set<unknown>>();
      for (const target of inDependencyOrder(to.entityMetadatas)) {
        const { tableName } = target;
        const source = from.entityMetadatas.find((e) => e.tableName === tableName);
        const present = await runner.getTable(tableName);
        const result: CopiedTable = { table: tableName, rows: 0, orphans: 0, adjusted: 0 };
        report.push(result);
        if (!source || !present) continue;

        const have = new Set(present.columns.map((c) => c.name));
        const columns = target.columns.filter((c) => have.has(c.databaseName));
        const sourceColumn = new Map(source.columns.map((c) => [c.databaseName, c]));
        const primary = target.primaryColumns.map((c) => c.databaseName);
        const parents = target.foreignKeys.map((key) => ({
          column: key.columnNames[0],
          ids: copied.get(key.referencedTablePath) ?? new Set<unknown>(),
        }));
        const names = columns.map((c) => `"${c.databaseName}"`).join(', ');
        const placeholders = `(${columns.map(() => '?').join(', ')})`;
        const ids = new Set<unknown>();
        copied.set(tableName, ids);

        const adjust = (value: unknown, column: ColumnMetadata): unknown => {
          let next = value;
          if (typeof value === 'string') next = value.replaceAll('\0', '');
          else if (typeof value === 'number' && WHOLE.has(String(column.type))) next = Math.round(value);
          if (next !== value) result.adjusted++;
          return next;
        };

        const keys = await runner.query(`SELECT ${primary.map((p) => `"${p}"`).join(', ')} FROM "${tableName}"`) as Row[];
        const size = columns.some((c) => c.type === 'blob') ? BLOB_BATCH : BATCH;
        for (let at = 0; at < keys.length; at += size) {
          const batch = keys.slice(at, at + size);
          const match = `(${primary.map((p) => `"${p}" = ?`).join(' AND ')})`;
          const rows = await from.query<Row[]>(
            `SELECT ${names} FROM "${tableName}" WHERE ${batch.map(() => match).join(' OR ')}`,
            batch.flatMap((key) => primary.map((p) => key[p])),
          );
          const whole = rows.filter((row) =>
            parents.every(({ column, ids: known }) => row[column] === null || known.has(row[column])),
          );
          result.orphans += rows.length - whole.length;
          if (!whole.length) continue;
          const values = whole.flatMap((row) => {
            ids.add(row[primary[0]]);
            return columns.map((column) => {
              const read = from.driver.prepareHydratedValue(row[column.databaseName], sourceColumn.get(column.databaseName)!);
              return to.driver.preparePersistentValue(adjust(read, column), column) ?? null;
            });
          });
          await tx.query(`INSERT INTO "${tableName}" (${names}) VALUES ${whole.map(() => placeholders).join(', ')}`, values);
          result.rows += whole.length;
        }
        const [{ n }] = await tx.query<Array<{ n: number }>>(`SELECT COUNT(*) AS n FROM "${tableName}"`);
        if (Number(n) !== result.rows) throw new Error(`${tableName}: ${result.rows} rows sent, ${n} arrived.`);
      }
    });
  } finally {
    await runner.release();
  }
  return report;
}

/** "elements 10365, projects 53 ..." plus whatever could not be copied as it was. */
export function describeCopy(report: readonly CopiedTable[]): string {
  const filled = report.filter((t) => t.rows || t.orphans);
  const notes = filled.flatMap((t) => [
    ...(t.orphans ? [`${t.table}: ${t.orphans} rows left out, what they belonged to is gone`] : []),
    ...(t.adjusted ? [`${t.table}: ${t.adjusted} values adjusted (zero bytes or fractions)`] : []),
  ]);
  return [filled.map((t) => `${t.table} ${t.rows}`).join(', ') || 'nothing to copy', ...notes].join('\n');
}

/**
 * Opens an application database by PostgreSQL URL or SQLite file. `write` prepares its schema;
 * otherwise a file is opened read-only and has to exist.
 */
export async function openDatabase(place: string, { write }: { write: boolean }): Promise<DataSource> {
  const shared = { entities: ENTITIES, logging: false } satisfies Partial<DataSourceOptions>;
  let options: DataSourceOptions;
  if (isPostgresUrl(place)) {
    options = { ...postgresOptions({ ...process.env, DATABASE_URL: place }), ...shared, migrationsRun: write };
  } else {
    const database = resolve(place);
    if (!write && !existsSync(database)) throw new Error(`There is no database at ${database}.`);
    options = {
      type: 'better-sqlite3',
      database,
      ...shared,
      ...(write ? { migrations: MIGRATIONS, migrationsRun: true, enableWAL: true } : { readonly: true, fileMustExist: true }),
    };
  }
  return createDataSource(options).initialize();
}

/**
 * The first start on PostgreSQL. `DATABASE_COPY_FROM` names the SQLite file to bring along; it is
 * only read. With data in the old file and nothing said, starting would look like everything was
 * lost, so that is refused.
 */
export async function fillFromSqlite(
  db: DataSource,
  env: { DATABASE_PATH: string; DATABASE_COPY_FROM: string },
  log: (line: string) => void,
): Promise<void> {
  if (!isPostgres(db) || env.DATABASE_COPY_FROM === 'none' || !(await isEmptyDatabase(db))) return;
  const file = env.DATABASE_COPY_FROM || (existsSync(env.DATABASE_PATH) ? env.DATABASE_PATH : '');
  if (!file) return;
  const old = await openDatabase(file, { write: false });
  try {
    if (!env.DATABASE_COPY_FROM) {
      const tables = (await old.query<Array<{ name: string }>>("SELECT name FROM sqlite_master WHERE type = 'table'")).map((t) => t.name);
      if (!tables.includes('projects') || !(await old.query<unknown[]>('SELECT 1 FROM projects LIMIT 1')).length) return;
      throw new Error(
        `DATABASE_URL points to an empty database while ${resolve(file)} has projects. ` +
          'Set DATABASE_COPY_FROM to that file to bring them along, or to "none" to start empty.',
      );
    }
    log(`Copying ${resolve(file)} to PostgreSQL.`);
    log(`Copied: ${describeCopy(await copyDatabase(old, db))}`);
  } finally {
    await old.destroy();
  }
}
