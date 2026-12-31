import type { TableModel } from '@devdesigner/shared';

/** The tables that make up the project's database: copies placed on slides only illustrate them. */
export function ownTables(tables: readonly TableModel[]): TableModel[] {
   return tables.filter((t) => !t.slideId);
}

/** The tables to write SQL for: the project's own, or those on slides when it has no others. */
export function schemaTables(tables: readonly TableModel[]): TableModel[] {
   const own = ownTables(tables);
   return own.length ? own : [...tables];
}
