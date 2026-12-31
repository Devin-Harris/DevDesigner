// What differs between databases when a schema is written as DDL: quoting, column types,
// defaults, how a key counts up, and whether foreign keys may be added later.

import type { SqlDialect } from '../enums';
import type { ColumnModel, DataType, TableModel } from '../models';

/** Everything the generator asks a database about. */
export interface Dialect {
  /** Quote an identifier. */
  ident(name: string): string;
  /** A column's line inside CREATE TABLE. `alone`: it is the table's only primary-key column. */
  column(column: ColumnModel, table: TableModel, alone: boolean): string;
  /** Whether that line already says PRIMARY KEY, so the table must not. */
  keyInline?(column: ColumnModel): boolean;
  /** Statements a table needs before it (types). */
  before?(table: TableModel): string[];
  /** Index names are shared by the whole database, not just the table. */
  globalIndexNames: boolean;
  /** Foreign keys can only be part of CREATE TABLE, and may name a table that comes later. */
  keysInlineOnly: boolean;
  /** First lines of the script. */
  header: string[];
}

/** Numeric types MySQL accepts the UNSIGNED modifier on. */
const NUMERIC_TYPES = new Set(['INT', 'BIGINT', 'SMALLINT', 'TINYINT', 'MEDIUMINT', 'DECIMAL', 'FLOAT', 'DOUBLE']);

/** True for a type name that can be UNSIGNED. */
export function isNumericType(name: string | undefined): boolean {
  return NUMERIC_TYPES.has((name ?? '').toUpperCase());
}

// --- Defaults ----------------------------------------------------------------

/** Functions that mean the same everywhere but are spelled differently. */
const FUNCTIONS: ReadonlyArray<{ is: RegExp; mysql: string; postgres: string; sqlite: string }> = [
  {
    is: /^(CURRENT_TIMESTAMP(\(\d?\))?|NOW\(\)|LOCALTIMESTAMP(\(\))?|GETDATE\(\)|GETUTCDATE\(\)|SYSDATETIME\(\)|SYSUTCDATETIME\(\)|DATETIME\('NOW'\))$/,
    mysql: 'CURRENT_TIMESTAMP',
    postgres: 'CURRENT_TIMESTAMP',
    sqlite: 'CURRENT_TIMESTAMP',
  },
  {
    is: /^(CURRENT_DATE(\(\))?|CURDATE\(\))$/,
    mysql: '(CURRENT_DATE)',
    postgres: 'CURRENT_DATE',
    sqlite: 'CURRENT_DATE',
  },
  {
    is: /^(UUID\(\)|GEN_RANDOM_UUID\(\)|UUID_GENERATE_V4\(\)|NEWID\(\)|NEWSEQUENTIALID\(\))$/,
    mysql: '(UUID())',
    postgres: 'gen_random_uuid()',
    sqlite: '(lower(hex(randomblob(16))))',
  },
];

/**
 * Render a column default. Numbers, NULL / TRUE / FALSE and the functions above are written as
 * they are; everything else is a string literal.
 */
function renderDefault(value: string, column: ColumnModel, dialect: SqlDialect, quote: (s: string) => string): string {
  const trimmed = value.trim();
  if (trimmed === '') return quote('');
  const upper = trimmed.toUpperCase();
  // MySQL has always been given the spelling that was typed.
  if (dialect === 'mysql' && (upper === 'NOW()' || upper === 'CURRENT_TIMESTAMP()')) return upper;
  const fn = FUNCTIONS.find((f) => f.is.test(upper));
  if (fn) return fn[dialect];
  if (dialect === 'postgres' && baseName(column.dataType) === 'BOOLEAN' && /^(0|1|b'[01]')$/i.test(trimmed)) {
    return trimmed.includes('1') ? 'TRUE' : 'FALSE';
  }
  if (upper === 'NULL' || upper === 'TRUE' || upper === 'FALSE') return upper;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return trimmed;
  return quote(trimmed);
}

// --- Types -------------------------------------------------------------------

const baseName = (type: DataType): string => (type.name ?? '').toUpperCase();

/** "(10, 2)", "(20)" or nothing. */
function sizeOf(type: DataType): string {
  const args = type.args?.length ? type.args : type.length !== undefined ? [String(type.length)] : [];
  return args.length ? `(${args.join(', ')})` : '';
}

/** Names from other databases, for MySQL. */
const MYSQL_TYPES: Record<string, string> = {
  UUID: 'CHAR(36)',
  JSONB: 'JSON',
  BYTEA: 'BLOB',
  TIMESTAMPTZ: 'TIMESTAMP',
  INTERVAL: 'VARCHAR(64)',
  INET: 'VARCHAR(45)',
  CIDR: 'VARCHAR(45)',
  CITEXT: 'TEXT',
  XML: 'TEXT',
};

function mysqlType(dataType: DataType): string {
  const name = baseName(dataType);
  switch (name) {
    case 'INT':
    case 'BIGINT':
    case 'TEXT':
    case 'DATE':
    case 'DATETIME':
    case 'TIMESTAMP':
    case 'FLOAT':
    case 'JSON':
      return name;
    case 'BOOLEAN':
      return 'TINYINT(1)';
    case 'VARCHAR':
      return `VARCHAR(${dataType.length ?? 255})`;
    case 'DECIMAL': {
      const [precision, scale] = dataType.args ?? [];
      if (precision !== undefined && scale !== undefined) return `DECIMAL(${precision}, ${scale})`;
      if (dataType.length !== undefined) return `DECIMAL(${dataType.length})`;
      return 'DECIMAL(10, 0)';
    }
    case 'ENUM': {
      const members = (dataType.args ?? []).map((member) => mysqlString(member));
      // An ENUM with no members is invalid MySQL; leave a hint rather than emit
      // broken DDL the user cannot run.
      return members.length ? `ENUM(${members.join(', ')})` : 'ENUM() /* TODO: add ENUM values */';
    }
    default:
      return MYSQL_TYPES[name] ?? `${name || 'VARCHAR'}${sizeOf(dataType)}`;
  }
}

/** By PostgreSQL's names; what is not listed is passed on. */
const POSTGRES_TYPES: Record<string, string> = {
  INT: 'INTEGER',
  TINYINT: 'SMALLINT',
  MEDIUMINT: 'INTEGER',
  YEAR: 'SMALLINT',
  FLOAT: 'DOUBLE PRECISION',
  DOUBLE: 'DOUBLE PRECISION',
  // MySQL's TIMESTAMP is a moment in time, its DATETIME a clock reading.
  DATETIME: 'TIMESTAMP',
  TIMESTAMP: 'TIMESTAMPTZ',
  JSON: 'JSONB',
  TINYTEXT: 'TEXT',
  MEDIUMTEXT: 'TEXT',
  LONGTEXT: 'TEXT',
  BLOB: 'BYTEA',
  TINYBLOB: 'BYTEA',
  MEDIUMBLOB: 'BYTEA',
  LONGBLOB: 'BYTEA',
  BINARY: 'BYTEA',
  VARBINARY: 'BYTEA',
};

/** PostgreSQL has no UNSIGNED: the next larger type holds the same numbers. */
const WIDER: Record<string, string> = { SMALLINT: 'INTEGER', INTEGER: 'BIGINT' };

function postgresType(column: ColumnModel, table: TableModel): string {
  const name = baseName(column.dataType);
  if (name === 'VARCHAR') return `VARCHAR(${column.dataType.length ?? 255})`;
  if (name === 'ENUM') {
    return column.dataType.args?.length ? ansiIdent(enumTypeName(table, column)) : 'TEXT /* TODO: add ENUM values */';
  }
  const mapped = POSTGRES_TYPES[name];
  if (mapped) return column.isUnsigned && name !== 'TINYINT' ? (WIDER[mapped] ?? mapped) : mapped;
  if (name === 'SMALLINT' && column.isUnsigned) return 'INTEGER';
  return `${name || 'TEXT'}${sizeOf(column.dataType)}`;
}

const enumTypeName = (table: TableModel, column: ColumnModel): string => `${table.name}_${column.name}`;

/** SQLite knows five kinds of storage; a declared type picks one by its name. */
function sqliteType(dataType: DataType): string {
  const name = baseName(dataType);
  if (/^(INT|BIGINT|SMALLINT|TINYINT|MEDIUMINT|YEAR)$/.test(name)) return 'INTEGER';
  if (/^(FLOAT|DOUBLE)$/.test(name)) return 'REAL';
  if (/(BLOB|BINARY|BYTEA)$/.test(name)) return 'BLOB';
  if (name === 'VARCHAR') return `VARCHAR(${dataType.length ?? 255})`;
  if (name === 'DECIMAL') return `DECIMAL${sizeOf(dataType)}`;
  if (/^(BOOLEAN|DATE|DATETIME|TIMESTAMP|TIME)$/.test(name)) return name;
  return 'TEXT';
}

// --- Dialects ----------------------------------------------------------------

/** Single-quote a string literal, escaping backslashes and single quotes. */
function mysqlString(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
}

const ansiString = (value: string): string => `'${value.replace(/'/g, "''")}'`;
const ansiIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;

const hasDefault = (column: ColumnModel): column is ColumnModel & { defaultValue: string } =>
  column.defaultValue !== undefined && column.defaultValue !== null && column.defaultValue !== '';

const mysql: Dialect = {
  ident: (name) => '`' + name.replace(/`/g, '``') + '`',
  column(column) {
    const parts = [mysql.ident(column.name), mysqlType(column.dataType)];
    if (column.isUnsigned && isNumericType(column.dataType.name)) parts.push('UNSIGNED');
    // Primary-key columns are implicitly NOT NULL in MySQL; make it explicit.
    if (column.isPrimaryKey || !column.isNullable) parts.push('NOT NULL');
    if (column.isAutoIncrement) parts.push('AUTO_INCREMENT');
    if (hasDefault(column)) parts.push(`DEFAULT ${renderDefault(column.defaultValue, column, 'mysql', mysqlString)}`);
    // A UNIQUE clause on a PK column is redundant with PRIMARY KEY, so skip it.
    if (column.isUnique && !column.isPrimaryKey) parts.push('UNIQUE');
    return parts.join(' ');
  },
  globalIndexNames: false,
  keysInlineOnly: false,
  header: [],
};

const postgres: Dialect = {
  ident: ansiIdent,
  column(column, table) {
    const type = postgresType(column, table);
    const parts = [ansiIdent(column.name), type];
    const counts = column.isAutoIncrement && /^(SMALLINT|INTEGER|BIGINT)$/.test(type);
    if (counts) parts.push('GENERATED BY DEFAULT AS IDENTITY');
    if (column.isPrimaryKey || !column.isNullable) parts.push('NOT NULL');
    if (!counts && hasDefault(column)) {
      parts.push(`DEFAULT ${renderDefault(column.defaultValue, column, 'postgres', ansiString)}`);
    }
    if (column.isUnique && !column.isPrimaryKey) parts.push('UNIQUE');
    return parts.join(' ');
  },
  before: (table) =>
    table.columns
      .filter((c) => baseName(c.dataType) === 'ENUM' && c.dataType.args?.length)
      .map(
        (c) =>
          `CREATE TYPE ${ansiIdent(enumTypeName(table, c))} AS ENUM (${(c.dataType.args ?? []).map((a) => ansiString(a)).join(', ')});`,
      ),
  globalIndexNames: true,
  keysInlineOnly: false,
  header: [],
};

const sqlite: Dialect = {
  ident: ansiIdent,
  column(column, _table, alone) {
    const name = ansiIdent(column.name);
    // The only way SQLite counts up a key.
    if (alone && sqlite.keyInline?.(column)) return `${name} INTEGER PRIMARY KEY AUTOINCREMENT`;
    const parts = [name, sqliteType(column.dataType)];
    if (column.isPrimaryKey || !column.isNullable) parts.push('NOT NULL');
    if (hasDefault(column)) parts.push(`DEFAULT ${renderDefault(column.defaultValue, column, 'sqlite', ansiString)}`);
    if (column.isUnique && !column.isPrimaryKey) parts.push('UNIQUE');
    if (baseName(column.dataType) === 'ENUM' && column.dataType.args?.length) {
      parts.push(`CHECK (${name} IN (${column.dataType.args.map((a) => ansiString(a)).join(', ')}))`);
    }
    return parts.join(' ');
  },
  keyInline: (column) => column.isPrimaryKey && column.isAutoIncrement && sqliteType(column.dataType) === 'INTEGER',
  globalIndexNames: true,
  keysInlineOnly: true,
  header: ['-- SQLite only checks foreign keys on connections that ask for it.', 'PRAGMA foreign_keys = ON;'],
};

export const DIALECTS: Readonly<Record<SqlDialect, Dialect>> = { mysql, postgres, sqlite };
