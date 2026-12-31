import { DataSource, type DataSourceOptions, type QueryRunner } from 'typeorm';
import type { ColumnType } from 'typeorm/driver/types/ColumnTypes';
import { POSTGRES_MIGRATIONS } from './schema-files';

export type PostgresOptions = Extract<DataSourceOptions, { type: 'postgres' }>;

/** Name of the app's own connections; edits made by anything else are picked up by their triggers. */
export const APPLICATION_NAME = 'devdesigner';

export function isPostgresUrl(url: string | undefined): url is string {
  return /^postgres(ql)?:\/\//.test(url ?? '');
}

/** Connection options for `DATABASE_URL`. The schema comes from migrations only. */
export function postgresOptions(env: NodeJS.ProcessEnv): PostgresOptions {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- only installations that use PostgreSQL load the driver
  const pg = require('pg') as typeof import('pg');
  // COUNT and SUM come as text otherwise; none of ours go beyond 2^53.
  pg.types.setTypeParser(pg.types.builtins.INT8, Number);
  pg.types.setTypeParser(pg.types.builtins.NUMERIC, Number);
  const ssl = env.DATABASE_SSL ?? 'false';
  return {
    type: 'postgres',
    driver: pg,
    url: env.DATABASE_URL,
    // Hosted databases often use a certificate of their own: 'no-verify' encrypts without checking it.
    ssl: ssl === 'true' ? true : ssl === 'no-verify' ? { rejectUnauthorized: false } : false,
    applicationName: APPLICATION_NAME,
    poolSize: Number(env.DATABASE_POOL_SIZE ?? 10),
    connectTimeoutMS: 10_000,
    extra: {
      idleTimeoutMillis: 60_000,
      // Dates without a zone in hand-written SQL are UTC, like everything the app stores. As statements,
      // because poolers in front of a hosted database drop what is said while connecting.
      onConnect: (client: { query(sql: string): Promise<unknown> }) =>
        client.query(`SET TIME ZONE 'UTC'; SET application_name = '${APPLICATION_NAME}'`),
    },
    migrations: POSTGRES_MIGRATIONS,
    installExtensions: false,
  };
}

/** Column types as the entities name them (for SQLite) and what PostgreSQL calls them. */
const COLUMN_TYPES: Readonly<Record<string, string>> = {
  datetime: 'timestamp with time zone',
  blob: 'bytea',
};

/** Declared as whole numbers, but fractions are accepted (SQLite stores what it is given). */
const FRACTIONS: ReadonlySet<string> = new Set(['elements.zIndex']);

/** Two transactions waited for each other and PostgreSQL ended one of them: run that one again. */
const RETRY = new Set(['40P01', '40001']);
const ATTEMPTS = 4;

/**
 * The app's data source on PostgreSQL. Entities and hand-written SQL are written once, for
 * SQLite; this is where both are put into PostgreSQL's words.
 */
export class PostgresDataSource extends DataSource {
  constructor(options: PostgresOptions) {
    super(options);
    const driver = this.driver;
    const normalize = driver.normalizeType.bind(driver);
    driver.normalizeType = (column) =>
      (typeof column.type === 'string' && COLUMN_TYPES[column.type]) || normalize(column);
    driver.supportedDataTypes.push('datetime' as ColumnType, 'blob' as ColumnType);
    const zoned: ColumnType = 'timestamp with time zone';
    Object.assign(driver.mappedDataTypes, { createDate: zoned, updateDate: zoned, deleteDate: zoned });
    this.retryDeadlocks();
  }

  private retryDeadlocks(): void {
    const manager = this.manager as { transaction: (...args: unknown[]) => Promise<unknown> };
    const transaction = manager.transaction.bind(manager);
    manager.transaction = async (...args) => {
      for (let attempt = 1; ; attempt++) {
        try {
          return await transaction(...args);
        } catch (err) {
          const code = (err as { driverError?: { code?: string } }).driverError?.code;
          if (attempt === ATTEMPTS || !code || !RETRY.has(code)) throw err;
        }
      }
    };
  }

  /**
   * Ids stay text: the columns that point at them are, and PostgreSQL does not compare the two.
   * TypeORM insists on type uuid for ids it generates, so here the database does that.
   */
  protected override async buildMetadatas(): Promise<void> {
    await super.buildMetadatas();
    for (const entity of this.entityMetadatas) {
      for (const column of entity.columns) {
        // SQLite does not enforce lengths, so neither may this: nothing that fits there is refused here.
        column.length = '';
        if (FRACTIONS.has(`${entity.tableName}.${column.databaseName}`)) column.type = 'double precision';
        // Set by TypeORM on ids it generates and on the columns that point at them.
        if (column.type === 'uuid') column.type = 'character varying';
        if (column.generationStrategy !== 'uuid') continue;
        column.default = () => 'gen_random_uuid()';
        column.isGenerated = false;
        column.generationStrategy = undefined;
      }
      entity.generatedColumns = entity.generatedColumns.filter((column) => column.isGenerated);
      entity.hasUUIDGeneratedColumns = false;
    }
  }

  /** Hand-written SQL only: what TypeORM builds itself goes to the query runner directly. */
  override query<T = unknown>(sql: string, parameters?: unknown[], queryRunner?: QueryRunner): Promise<T> {
    return super.query(toPostgres(sql), parameters as never, queryRunner);
  }
}

const translated = new Map<string, string>();
const TOKENS = /'(?:[^']|'')*'|"(?:[^"]|"")*"|\?|\bLIKE\b|\b[a-z_][a-z0-9_]*[A-Z]\w*/g;

/**
 * SQL as the app writes it, for PostgreSQL: `?` numbered, camelCase names quoted (unquoted ones
 * are folded to lower case), and LIKE that ignores case as SQLite's does.
 */
export function toPostgres(sql: string): string {
  const known = translated.get(sql);
  if (known !== undefined) return known;
  let n = 0;
  const out = sql.replace(TOKENS, (token) => {
    if (token === '?') return `$${++n}`;
    if (token === 'LIKE') return 'ILIKE';
    return token[0] === "'" || token[0] === '"' ? token : `"${token}"`;
  });
  if (translated.size > 500) translated.clear();
  translated.set(sql, out);
  return out;
}
