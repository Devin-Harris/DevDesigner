import { DestroyRef, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { validateSchema, type RelationshipModel, type TableModel, type ValidationIssue } from '@devdesigner/shared';
import { ownTables } from '../helpers/schema-tables.helper';
import { ProjectStore } from '../state/project/project.store';
import { EditorViewportService } from './editor-viewport.service';

/** Checks run once the schema has been left alone for this long. */
const CHECK_DELAY_MS = 350;

/** The problems in a set of tables, the ones that stop the SQL from running first. */
export function checkTables(
   tables: readonly TableModel[],
   relationships: readonly RelationshipModel[]
): ValidationIssue[] {
   if (!tables.length) return [];
   const schema = { tables: [...tables], relationships: [...relationships], lifelines: [], sequenceMessages: [] };
   return validateSchema(schema).sort((a, b) => Number(a.severity === 'warning') - Number(b.severity === 'warning'));
}

/** What is wrong with the project's tables, kept up to date while they are edited. */
@Injectable()
export class SchemaCheckService {
   private readonly store = inject(ProjectStore);
   private readonly viewport = inject(EditorViewportService);

   private readonly found = signal<ValidationIssue[]>([]);
   readonly issues$ = this.found.asReadonly();

   private timer: ReturnType<typeof setTimeout> | undefined;

   constructor() {
      effect(() => {
         const tables = ownTables(this.store.tables());
         const relationships = this.store.relationships();
         clearTimeout(this.timer);
         if (!tables.length) return untracked(() => this.found.set([]));
         this.timer = setTimeout(() => this.found.set(checkTables(tables, relationships)), CHECK_DELAY_MS);
      });
      inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
   }

   /** Select what an issue is about and bring it into view. */
   reveal(issue: ValidationIssue): void {
      const id = issue.targetId;
      const relationship = this.store.relationships().find((r) => r.id === id);
      const columnId = relationship?.sourceColumnId ?? id;
      const table = this.store
         .tables()
         .find(
            (t) => t.id === id || t.columns.some((c) => c.id === columnId) || (t.indexes ?? []).some((i) => i.id === id)
         );
      if (relationship) this.store.setSelection([], [relationship.id]);
      else if (table) this.store.setSelection([table.id], []);
      if (table) this.viewport.panToWorld({ x: table.x + 160, y: table.y + 120 });
   }
}
