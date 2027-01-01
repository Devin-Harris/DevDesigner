// Dialect-aware SQL generator. Pure and environment-agnostic so the server uses
// it canonically for export and the client calls the exact same code for instant
// previews (see BUILD_INSTRUCTIONS.md section 9). One implementation, no drift.
// What the databases disagree on (types, quoting, defaults) is in ./dialects.

export * from './data-type';
export * from './parse';
export { isNumericType } from './dialects';

import type { SqlDialect } from '../enums';
import { DIALECTS, type Dialect } from './dialects';
import type {
  ColumnModel,
  RelationshipModel,
  SchemaModel,
  TableModel,
} from '../models';

export interface GenerateSqlOptions {
  dialect: SqlDialect;
}

// --- Internal shapes used only while generating ------------------------------

/** A resolved foreign key: columns in one table pointing at as many in another. */
interface ForeignKey {
  name: string;
  fkTableId: string;
  fkColumnIds: string[];
  refTableId: string;
  refColumnIds: string[];
  onDelete?: string;
  onUpdate?: string;
}

/** Lookup of a column plus the table that owns it. */
interface ColumnLocation {
  table: TableModel;
  column: ColumnModel;
}

// --- Rendering ----------------------------------------------------------------

/** Build a `CONSTRAINT ... FOREIGN KEY ...` clause body for a resolved FK. */
function renderForeignKey(
  d: Dialect,
  fk: ForeignKey,
  locate: (columnId: string) => ColumnLocation | undefined,
  tablesById: Map<string, TableModel>,
): string | null {
  const refTable = tablesById.get(fk.refTableId);
  if (!refTable || ![...fk.fkColumnIds, ...fk.refColumnIds].every((id) => locate(id))) {
    return null;
  }
  const names = (ids: readonly string[]): string => ids.map((id) => d.ident(locate(id)?.column.name ?? '')).join(', ');
  const clause =
    `CONSTRAINT ${d.ident(fk.name)} FOREIGN KEY (${names(fk.fkColumnIds)}) ` +
    `REFERENCES ${d.ident(refTable.name)} (${names(fk.refColumnIds)})`;
  const actions: string[] = [];
  if (fk.onDelete) {
    actions.push(`ON DELETE ${fk.onDelete.toUpperCase()}`);
  }
  if (fk.onUpdate) {
    actions.push(`ON UPDATE ${fk.onUpdate.toUpperCase()}`);
  }
  return actions.length ? `${clause} ${actions.join(' ')}` : clause;
}

/** Render one CREATE TABLE statement, optionally embedding inline foreign keys. */
function renderCreateTable(
  d: Dialect,
  table: TableModel,
  inlineForeignKeys: ForeignKey[],
  locate: (columnId: string) => ColumnLocation | undefined,
  tablesById: Map<string, TableModel>,
): string {
  const pkColumns = table.columns.filter((column) => column.isPrimaryKey);
  const alone = pkColumns.length === 1;
  const lines: string[] = table.columns.map((column) => `  ${d.column(column, table, alone)}`);

  if (pkColumns.length && !(alone && d.keyInline?.(pkColumns[0]))) {
    const pkList = pkColumns.map((column) => d.ident(column.name)).join(', ');
    lines.push(`  PRIMARY KEY (${pkList})`);
  }

  for (const fk of inlineForeignKeys) {
    const clause = renderForeignKey(d, fk, locate, tablesById);
    if (clause) {
      lines.push(`  ${clause}`);
    }
  }

  return `CREATE TABLE ${d.ident(table.name)} (\n${lines.join(',\n')}\n);`;
}

/**
 * Render a table's secondary indexes as standalone CREATE INDEX / CREATE UNIQUE
 * INDEX statements. Indexes covering no (still-present) column are skipped. `taken`: names
 * already used in the script, where the database shares them between tables.
 */
function renderCreateIndexes(d: Dialect, table: TableModel, taken: Set<string>): string[] {
  if (!table.indexes?.length) {
    return [];
  }
  const columnById = new Map(table.columns.map((c) => [c.id, c]));
  const statements: string[] = [];
  for (const index of [...table.indexes].sort((a, b) => a.name.localeCompare(b.name))) {
    const cols = index.columnIds
      .map((id) => columnById.get(id))
      .filter((c): c is ColumnModel => Boolean(c));
    if (!cols.length) {
      continue;
    }
    let name = index.name;
    if (d.globalIndexNames) {
      if (taken.has(name.toLowerCase())) name = `${table.name}_${name}`;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${table.name}_${index.name}_${n}`;
      taken.add(name.toLowerCase());
    }
    const unique = index.isUnique ? 'UNIQUE ' : '';
    const colList = cols.map((c) => d.ident(c.name)).join(', ');
    statements.push(
      `CREATE ${unique}INDEX ${d.ident(name)} ON ${d.ident(table.name)} (${colList});`,
    );
  }
  return statements;
}

/** Render a deferred foreign key as a standalone ALTER TABLE statement. */
function renderAlterTableForeignKey(
  d: Dialect,
  fk: ForeignKey,
  locate: (columnId: string) => ColumnLocation | undefined,
  tablesById: Map<string, TableModel>,
): string | null {
  const fkTable = tablesById.get(fk.fkTableId);
  if (!fkTable) {
    return null;
  }
  const clause = renderForeignKey(d, fk, locate, tablesById);
  if (!clause) {
    return null;
  }
  return `ALTER TABLE ${d.ident(fkTable.name)} ADD ${clause};`;
}

// --- Relationship resolution -------------------------------------------------

/**
 * Turn relationships into concrete foreign keys, and synthesize junction tables
 * for MANY_TO_MANY. UI convention (see connectors.helper): for ONE_TO_MANY the
 * source is the "one" side and the target is the "many" side, so the FK lives on
 * the target and references the source. ONE_TO_ONE places the FK on the target
 * as well. MANY_TO_MANY cannot be a single FK, so a junction table is generated.
 */
function resolveRelationships(
  relationships: RelationshipModel[],
  locate: (columnId: string) => ColumnLocation | undefined,
): { foreignKeys: ForeignKey[]; junctionTables: TableModel[] } {
  const foreignKeys: ForeignKey[] = [];
  const junctionTables: TableModel[] = [];
  const usedNames = new Set<string>();

  const uniqueFkName = (base: string): string => {
    let name = base;
    let n = 2;
    while (usedNames.has(name)) {
      name = `${base}_${n++}`;
    }
    usedNames.add(name);
    return name;
  };

  // Deterministic order so output diffs cleanly.
  const ordered = [...relationships].sort((a, b) => a.id.localeCompare(b.id));

  for (const rel of ordered) {
    const source = locate(rel.sourceColumnId);
    const target = locate(rel.targetColumnId);
    if (!source || !target) {
      continue; // dangling endpoint; skip rather than emit invalid SQL
    }

    if (rel.type === 'MANY_TO_MANY') {
      junctionTables.push(buildJunctionTable(rel, source, target));
      continue;
    }

    // FK on the target (many / dependent) side referencing the source (one) side.
    const base = `fk_${target.table.name}_${target.column.name}`;
    foreignKeys.push({
      name: uniqueFkName(base),
      fkTableId: target.table.id,
      fkColumnIds: [target.column.id],
      refTableId: source.table.id,
      refColumnIds: [source.column.id],
      onDelete: rel.onDelete,
      onUpdate: rel.onUpdate,
    });
  }

  return { foreignKeys: joinCompositeKeys(foreignKeys, locate), junctionTables };
}

/**
 * Relationships are drawn column by column. Those that together cover a primary key of several
 * columns are one foreign key: a database refuses a key that points at only part of it.
 */
function joinCompositeKeys(
  keys: ForeignKey[],
  locate: (columnId: string) => ColumnLocation | undefined,
): ForeignKey[] {
  const groups = new Map<string, ForeignKey[]>();
  for (const key of keys) {
    const pair = `${key.fkTableId}>${key.refTableId}`;
    groups.set(pair, [...(groups.get(pair) ?? []), key]);
  }
  const joined = new Map<ForeignKey, ForeignKey | null>();
  for (const group of groups.values()) {
    const primary = locate(group[0].refColumnIds[0])?.table.columns.filter((c) => c.isPrimaryKey) ?? [];
    const parts = primary.map((c) => group.filter((key) => key.refColumnIds[0] === c.id));
    if (primary.length < 2 || !parts.every((p) => p.length === 1)) continue;
    const [first, ...rest] = parts.map(([key]) => key);
    joined.set(first, {
      ...first,
      fkColumnIds: [first, ...rest].map((key) => key.fkColumnIds[0]),
      refColumnIds: primary.map((c) => c.id),
    });
    for (const key of rest) joined.set(key, null);
  }
  return keys.flatMap((key) => {
    const to = joined.get(key);
    return to === undefined ? [key] : to ? [to] : [];
  });
}

/** Build a junction table model for a MANY_TO_MANY relationship. */
function buildJunctionTable(
  rel: RelationshipModel,
  source: ColumnLocation,
  target: ColumnLocation,
): TableModel {
  const tableName = `${source.table.name}_${target.table.name}`;
  const sourceCol: ColumnModel = {
    id: `${rel.id}__src`,
    name: `${source.table.name}_${source.column.name}`,
    dataType: { ...source.column.dataType },
    // MySQL refuses a foreign key between a signed and an unsigned column.
    ...(source.column.isUnsigned ? { isUnsigned: true } : {}),
    isPrimaryKey: true,
    isNullable: false,
    isUnique: false,
    isAutoIncrement: false,
  };
  const targetCol: ColumnModel = {
    id: `${rel.id}__tgt`,
    name: `${target.table.name}_${target.column.name}`,
    dataType: { ...target.column.dataType },
    ...(target.column.isUnsigned ? { isUnsigned: true } : {}),
    isPrimaryKey: true,
    isNullable: false,
    isUnique: false,
    isAutoIncrement: false,
  };
  return {
    id: `__junction__${rel.id}`,
    name: tableName,
    columns: [sourceCol, targetCol],
    x: 0,
    y: 0,
  };
}

// --- Topological ordering ----------------------------------------------------

/**
 * Order tables so a referenced table precedes the tables that depend on it.
 * Uses Kahn's algorithm with alphabetical tie-breaking for deterministic output.
 * Tables left over from a dependency cycle are appended alphabetically; callers
 * decide per-FK whether it can be inline (referenced table comes first) or must
 * be deferred to an ALTER TABLE.
 */
function orderTables(tables: TableModel[], foreignKeys: ForeignKey[]): TableModel[] {
  const byId = new Map(tables.map((t) => [t.id, t]));
  const inDegree = new Map<string, number>(tables.map((t) => [t.id, 0]));
  const dependents = new Map<string, string[]>(tables.map((t) => [t.id, []]));

  for (const fk of foreignKeys) {
    // Edge: referenced table -> dependent (FK) table. Ignore self-references
    // (they never constrain ordering) and edges to unknown tables.
    if (
      fk.refTableId === fk.fkTableId ||
      !byId.has(fk.refTableId) ||
      !byId.has(fk.fkTableId)
    ) {
      continue;
    }
    dependents.get(fk.refTableId)!.push(fk.fkTableId);
    inDegree.set(fk.fkTableId, (inDegree.get(fk.fkTableId) ?? 0) + 1);
  }

  const ready = tables
    .filter((t) => (inDegree.get(t.id) ?? 0) === 0)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => t.id);

  const order: string[] = [];
  const seen = new Set<string>();
  while (ready.length) {
    const id = ready.shift()!;
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    order.push(id);
    const next = [...dependents.get(id)!].sort((a, b) =>
      byId.get(a)!.name.localeCompare(byId.get(b)!.name),
    );
    for (const dep of next) {
      inDegree.set(dep, (inDegree.get(dep) ?? 0) - 1);
      if ((inDegree.get(dep) ?? 0) === 0) {
        ready.push(dep);
      }
    }
  }

  // Any tables still unseen are part of a cycle; append them alphabetically.
  const leftovers = tables
    .filter((t) => !seen.has(t.id))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => t.id);

  return [...order, ...leftovers].map((id) => byId.get(id)!);
}

// --- Public generator --------------------------------------------------------

/** MySQL DDL (see `generateSql`). */
export function generateMySQL(schema: SchemaModel): string {
  return generateSql(schema, { dialect: 'mysql' });
}

/**
 * Generate DDL from a schema model. Deterministic: table order is a stable
 * topological sort and every list is sorted, so exports diff cleanly.
 */
export function generateSql(schema: SchemaModel, options: GenerateSqlOptions): string {
  const d = DIALECTS[options.dialect];
  if (!d) throw new Error(`SQL dialect "${options.dialect}" is not supported.`);
  const baseTables = schema.tables;
  const columnIndex = new Map<string, ColumnLocation>();
  for (const table of baseTables) {
    for (const column of table.columns) {
      columnIndex.set(column.id, { table, column });
    }
  }

  const { foreignKeys, junctionTables } = resolveRelationships(
    schema.relationships,
    (id) => columnIndex.get(id),
  );

  // Junction tables contribute their own columns to the location index and their
  // own foreign keys back to the two endpoints.
  const junctionForeignKeys: ForeignKey[] = [];
  for (const junction of junctionTables) {
    for (const column of junction.columns) {
      columnIndex.set(column.id, { table: junction, column });
    }
  }

  const allTables = [...baseTables, ...junctionTables];
  const tablesById = new Map(allTables.map((t) => [t.id, t]));

  // Build junction FKs now that all tables are known. Each junction column
  // references the endpoint column it was derived from.
  for (const junction of junctionTables) {
    const relId = junction.id.replace('__junction__', '');
    const [srcCol, tgtCol] = junction.columns;
    const rel = schema.relationships.find((r) => r.id === relId);
    if (!rel) {
      continue;
    }
    const src = columnIndex.get(rel.sourceColumnId);
    const tgt = columnIndex.get(rel.targetColumnId);
    if (src) {
      junctionForeignKeys.push({
        name: `fk_${junction.name}_${srcCol.name}`,
        fkTableId: junction.id,
        fkColumnIds: [srcCol.id],
        refTableId: src.table.id,
        refColumnIds: [src.column.id],
        onDelete: rel.onDelete,
        onUpdate: rel.onUpdate,
      });
    }
    if (tgt) {
      junctionForeignKeys.push({
        name: `fk_${junction.name}_${tgtCol.name}`,
        fkTableId: junction.id,
        fkColumnIds: [tgtCol.id],
        refTableId: tgt.table.id,
        refColumnIds: [tgt.column.id],
        onDelete: rel.onDelete,
        onUpdate: rel.onUpdate,
      });
    }
  }

  const allForeignKeys = [...foreignKeys, ...junctionForeignKeys];
  const ordered = orderTables(allTables, allForeignKeys);
  const position = new Map(ordered.map((t, i) => [t.id, i]));

  // Decide inline vs deferred per FK. An FK is inline-safe when its referenced
  // table is created before (or is) its own table; otherwise defer to ALTER.
  const inlineByTable = new Map<string, ForeignKey[]>();
  const deferred: ForeignKey[] = [];
  for (const fk of allForeignKeys) {
    const fkPos = position.get(fk.fkTableId);
    const refPos = position.get(fk.refTableId);
    if (fkPos === undefined || refPos === undefined) {
      continue;
    }
    const inlineSafe = d.keysInlineOnly || fk.refTableId === fk.fkTableId || refPos < fkPos;
    if (inlineSafe) {
      const list = inlineByTable.get(fk.fkTableId) ?? [];
      list.push(fk);
      inlineByTable.set(fk.fkTableId, list);
    } else {
      deferred.push(fk);
    }
  }

  const locate = (id: string) => columnIndex.get(id);
  const statements: string[] = d.header.length ? [d.header.join('\n')] : [];
  const indexNames = new Set<string>();

  for (const table of ordered) {
    const inline = (inlineByTable.get(table.id) ?? []).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    statements.push(...(d.before?.(table) ?? []));
    statements.push(renderCreateTable(d, table, inline, locate, tablesById));
    statements.push(...renderCreateIndexes(d, table, indexNames));
  }

  if (deferred.length) {
    statements.push('-- Foreign keys deferred to break dependency cycles.');
    for (const fk of deferred.sort((a, b) => a.name.localeCompare(b.name))) {
      const stmt = renderAlterTableForeignKey(d, fk, locate, tablesById);
      if (stmt) {
        statements.push(stmt);
      }
    }
  }

  return statements.join('\n\n') + '\n';
}
