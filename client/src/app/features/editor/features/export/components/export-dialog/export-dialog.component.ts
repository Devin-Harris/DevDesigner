import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import {
   generateSql,
   SQL_DIALECTS,
   type RelationshipModel,
   type SqlDialect,
   type TableModel,
   type ValidationIssue,
} from '@devdesigner/shared';
import { downloadText } from '../../helpers/image-export.helper';
import { IconComponent } from '../../../../../../shared/ui/components/icon/icon.component';
import {
   SegmentedComponent,
   type SegmentedOption,
} from '../../../../../../shared/ui/components/segmented/segmented.component';

export interface ExportDialogData {
   tables: TableModel[];
   relationships: RelationshipModel[];
   baseName: string;
   /** True when the SQL covers only the current marquee selection. */
   selectionOnly: boolean;
   /** What is wrong with these tables, the worst first. */
   issues: ValidationIssue[];
   /** Show on the canvas what an issue is about. */
   reveal(issue: ValidationIssue): void;
}

const LABELS: Record<SqlDialect, string> = { mysql: 'MySQL', postgres: 'PostgreSQL', sqlite: 'SQLite' };
const DIALECT_KEY = 'dd-sql-dialect';

/** The database picked last time. */
function lastDialect(): SqlDialect {
   const saved = localStorage.getItem(DIALECT_KEY);
   return SQL_DIALECTS.find((d) => d === saved) ?? 'mysql';
}

/**
 * SQL export: the DDL for the chosen database with copy and download, and what would stop it from
 * running. Written by the shared, pure generator, so client and server never drift.
 */
@Component({
   selector: 'dd-export-dialog',
   changeDetection: ChangeDetectionStrategy.OnPush,
   imports: [FormsModule, MatDialogModule, IconComponent, SegmentedComponent],
   templateUrl: './export-dialog.component.html',
   styleUrl: './export-dialog.component.scss',
})
export class ExportDialogComponent {
   private readonly snackBar = inject(MatSnackBar);
   private readonly dialogRef = inject<MatDialogRef<ExportDialogComponent>>(MatDialogRef);
   protected readonly data = inject<ExportDialogData>(MAT_DIALOG_DATA);

   protected readonly dialects: SegmentedOption<SqlDialect>[] = SQL_DIALECTS.map((value) => ({
      value,
      label: LABELS[value],
   }));
   protected readonly dialect$ = signal(lastDialect());

   protected readonly sql$ = computed(() =>
      generateSql(
         {
            tables: this.data.tables,
            relationships: this.data.relationships,
            notes: [],
            elements: [],
            sequenceDiagrams: [],
            lifelines: [],
            sequenceMessages: [],
            viewport: { x: 0, y: 0, zoom: 1 },
         },
         { dialect: this.dialect$() }
      )
   );

   protected pickDialect(dialect: SqlDialect): void {
      this.dialect$.set(dialect);
      localStorage.setItem(DIALECT_KEY, dialect);
   }

   protected show(issue: ValidationIssue): void {
      this.dialogRef.close();
      this.data.reveal(issue);
   }

   protected async copy(): Promise<void> {
      try {
         await navigator.clipboard.writeText(this.sql$());
         this.snackBar.open('SQL copied to clipboard', undefined, { duration: 2000 });
      } catch {
         this.snackBar.open('Copy failed. Select the text and copy manually.', undefined, {
            duration: 3000,
         });
      }
   }

   protected download(): void {
      downloadText(this.sql$(), `${this.data.baseName}.sql`, 'text/plain');
   }
}
