import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { buildSpecFile, parseSqlDdl, type ParsedSql } from '@devdesigner/shared';
import { EditorActionsService } from '../../../core/editor-bridge/editor-actions.service';
import { ProjectsStore } from '../../state/projects/projects.store';
import { IconComponent } from '../../ui/components/icon/icon.component';
import type { SqlSource } from '../../services/sql-import.service';

export interface SqlImportData {
   source?: SqlSource;
   /** The tables can be added to the project that is open. */
   intoOpen: boolean;
}

/** Longer scripts (dumps with their data) are shown as a file, not as text to edit. */
const EDITABLE_CHARS = 200_000;
/** Reading is linear, but the tab waits for it. */
const MAX_CHARS = 20_000_000;
const PARSE_DELAY_MS = 180;
const SHOWN_TABLES = 40;

const count = (n: number, one: string): string => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;

/** Paste CREATE TABLE statements or open a dump, see what is in it, and turn it into tables. */
@Component({
   selector: 'dd-sql-import-dialog',
   changeDetection: ChangeDetectionStrategy.OnPush,
   imports: [MatDialogModule, MatTooltipModule, IconComponent],
   templateUrl: './sql-import-dialog.component.html',
   styleUrl: './sql-import-dialog.component.scss',
})
export class SqlImportDialogComponent {
   protected readonly data = inject<SqlImportData>(MAT_DIALOG_DATA);
   private readonly dialogRef = inject<MatDialogRef<SqlImportDialogComponent>>(MatDialogRef);
   private readonly editor = inject(EditorActionsService);
   private readonly projects = inject(ProjectsStore);
   private readonly snackBar = inject(MatSnackBar);

   protected readonly text$ = signal('');
   protected readonly fileName$ = signal<string | null>(null);
   protected readonly dragging$ = signal(false);
   protected readonly busy$ = signal(false);
   protected readonly error$ = signal<string | null>(null);

   /** A long script: its name and size stand in for the text. */
   protected readonly asFile$ = computed(() => {
      const chars = this.text$().length;
      if (chars <= EDITABLE_CHARS) return null;
      return { name: this.fileName$() ?? 'Pasted SQL', size: `${(chars / 1_000_000).toFixed(1)} MB` };
   });

   private readonly parsed = signal<ParsedSql | null>(null);
   protected readonly tables$ = computed(() => this.parsed()?.spec.tables ?? []);
   protected readonly shownTables$ = computed(() =>
      this.tables$()
         .slice(0, SHOWN_TABLES)
         .map((t) => ({ name: t.name, columns: count(t.columns.length, 'column') }))
   );
   protected readonly moreTables$ = computed(() => Math.max(0, this.tables$().length - SHOWN_TABLES));
   protected readonly summary$ = computed(() => {
      const spec = this.parsed()?.spec;
      if (!spec) return '';
      const indexes = spec.tables.reduce((n, t) => n + (t.indexes?.length ?? 0), 0);
      return [
         count(spec.tables.length, 'table'),
         count(spec.relationships.length, 'relationship'),
         ...(indexes ? [indexes === 1 ? '1 index' : `${indexes.toLocaleString()} indexes`] : []),
      ].join(', ');
   });
   protected readonly nothingFound$ = computed(() => !!this.parsed() && !this.tables$().length);
   protected readonly notes$ = computed(() => {
      const parsed = this.parsed();
      if (!parsed?.spec.tables.length) return [];
      const skipped = [...new Set(parsed.skipped)];
      return [
         ...(skipped.length ? [`Left out, not part of a diagram: ${skipped.join(', ')}.`] : []),
         ...parsed.warnings.slice(0, 20),
      ];
   });
   protected readonly ready$ = computed(() => this.tables$().length > 0 && !this.busy$());

   constructor() {
      if (this.data.source) this.load(this.data.source);
      let timer: ReturnType<typeof setTimeout> | undefined;
      effect(() => {
         const text = this.text$();
         clearTimeout(timer);
         timer = setTimeout(() => this.parsed.set(text.trim() ? parseSqlDdl(text) : null), PARSE_DELAY_MS);
      });
      inject(DestroyRef).onDestroy(() => clearTimeout(timer));
   }

   protected onText(text: string): void {
      this.load({ text });
   }

   protected async onFile(event: Event): Promise<void> {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      input.value = ''; // allow re-selecting the same file
      if (file) this.load({ name: file.name, text: await file.text() });
   }

   protected onDrag(event: DragEvent, over: boolean): void {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      this.dragging$.set(over);
   }

   protected async onDrop(event: DragEvent): Promise<void> {
      const file = event.dataTransfer?.files[0];
      if (!file) return;
      event.preventDefault();
      this.dragging$.set(false);
      this.load({ name: file.name, text: await file.text() });
   }

   private load(source: SqlSource): void {
      if (source.text.length > MAX_CHARS) {
         this.error$.set('That file is too large. Export the structure without the data and try again.');
         return;
      }
      this.error$.set(null);
      this.fileName$.set(source.name ?? null);
      this.text$.set(source.text);
   }

   /** Add the tables to the open project, or make a project of them. */
   protected async run(target: 'open' | 'new'): Promise<void> {
      const parsed = this.parsed();
      if (!parsed || !this.ready$()) return;
      this.busy$.set(true);
      this.error$.set(null);
      try {
         const projectName =
            this.fileName$()
               ?.replace(/\.[^.]+$/, '')
               .slice(0, 100) || 'Imported schema';
         const { file } = buildSpecFile(parsed.spec, { projectName });
         if (target === 'open') {
            await this.editor.importFile(file);
         } else {
            const created = await this.projects.importProject(file);
            this.projects.select(created.id);
         }
         this.dialogRef.close(target);
         this.snackBar.open(`Added ${count(parsed.spec.tables.length, 'table')}`, undefined, { duration: 2500 });
      } catch (err) {
         console.error('Could not import SQL', err);
         const detail = err instanceof HttpErrorResponse ? err.error?.message : (err as Error).message;
         this.error$.set(`Could not import this SQL${detail ? `: ${detail}` : '.'}`);
      } finally {
         this.busy$.set(false);
      }
   }
}
