import { inject, Injectable, signal } from '@angular/core';
import type { TableModel } from '@devdesigner/shared';
import { ErdEdits } from './erd-edits.service';

/** Adding a column and typing straight into it, from wherever "add column" was pressed. */
@Injectable({ providedIn: 'root' })
export class ColumnEntryService {
   private readonly edits = inject(ErdEdits);

   /** The new column whose name should open for typing on its card. */
   readonly pending = signal<{ tableId: string; columnId: string } | null>(null);

   addAndEdit(table: TableModel): void {
      if (!this.edits.canEdit$()) return;
      const names = new Set(table.columns.map((c) => c.name));
      let i = table.columns.length + 1;
      while (names.has(`column_${i}`)) i += 1;
      const id = crypto.randomUUID();
      this.pending.set({ tableId: table.id, columnId: id });
      void this.edits.addColumn(table.id, { id, name: `column_${i}`, dataType: { name: 'INT' } });
   }
}
