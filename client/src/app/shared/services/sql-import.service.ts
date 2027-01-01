import { inject, Injectable } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { EditorActionsService } from '../../core/editor-bridge/editor-actions.service';

/** SQL to import, with the name of the file it came from. */
export interface SqlSource {
   name?: string;
   text: string;
}

/** Whether a chosen or dropped file holds SQL. */
export function isSqlFile(file: File): boolean {
   return /\.(sql|ddl)$/i.test(file.name) || file.type === 'application/sql';
}

/** Opens "Import SQL" (loaded on first use). */
@Injectable({ providedIn: 'root' })
export class SqlImportService {
   private readonly dialog = inject(MatDialog);
   private readonly editor = inject(EditorActionsService);

   /** `source`: SQL to start with. The tables can go into the open project when it may be edited. */
   async open(source?: SqlSource): Promise<void> {
      const { SqlImportDialogComponent } = await import('../features/sql-import/sql-import-dialog.component');
      this.dialog.open(SqlImportDialogComponent, {
         width: '720px',
         maxWidth: '92vw',
         autoFocus: 'textarea',
         data: { source, intoOpen: this.editor.active$() && this.editor.canEdit$() },
      });
   }

   async openFile(file: File): Promise<void> {
      await this.open({ name: file.name, text: await file.text() });
   }
}
