import { signalStoreFeature, type, withMethods } from '@ngrx/signals';
import { firstValueFrom } from 'rxjs';
import type { ProjectExportFile } from '@devdesigner/shared';
import { applySchemaMutation } from '../helpers/schema-mutation.helper';
import { restoreFile } from '../helpers/restore-file.helper';
import type { ProjectInternalsWith } from './project-internals';

/** Merge an exported project file into the open project (import/clone domain). */
export function withProjectImportMethods() {
   return signalStoreFeature(
      type<
         ProjectInternalsWith<
            object,
            {
               setSelection(
                  tableIds: string[],
                  relationshipIds: string[],
                  elementIds?: string[],
                  messageIds?: string[],
                  lifelineIds?: string[],
                  diagramIds?: string[]
               ): void;
               deleteTable(tableId: string): Promise<void>;
               deleteElement(elementId: string): Promise<void>;
               deleteSequence(diagramId: string): Promise<void>;
            }
         >
      >(),
      withMethods((store) => {
         const { projectsApi } = store._api;

         /** What an import added, by id. */
         interface Imported {
            tables: string[];
            elements: string[];
            diagrams: string[];
         }

         /** Those of the rows that are still there, for putting them back. */
         function rowsOf(added: Imported): Parameters<typeof restoreFile>[0] {
            const tables = store.tables().filter((t) => added.tables.includes(t.id));
            const columns = new Set(tables.flatMap((t) => t.columns.map((c) => c.id)));
            const own = (row: { diagramId: string }): boolean => added.diagrams.includes(row.diagramId);
            return {
               tables,
               relationships: store
                  .relationships()
                  .filter((r) => columns.has(r.sourceColumnId) || columns.has(r.targetColumnId)),
               elements: store.elements().filter((e) => added.elements.includes(e.id)),
               sequenceDiagrams: store.sequenceDiagrams().filter((d) => added.diagrams.includes(d.id)),
               lifelines: store.lifelines().filter(own),
               sequenceMessages: store.sequenceMessages().filter(own),
            };
         }

         /** One undo step for a whole import. */
         function recordImport(projectId: string, added: Imported): void {
            let rows = rowsOf(added);
            store._history.push({
               undo: async () => {
                  rows = rowsOf(added);
                  // Lines before what they are bound to, frames last.
                  const rank = (type: string): number =>
                     type === 'arrow' || type === 'line' ? 0 : type === 'frame' ? 2 : 1;
                  const elements = [...(rows.elements ?? [])].sort((a, b) => rank(a.type) - rank(b.type));
                  await Promise.all([
                     ...elements.map((e) => store.deleteElement(e.id)),
                     ...(rows.tables ?? []).map((t) => store.deleteTable(t.id)),
                     ...(rows.sequenceDiagrams ?? []).map((d) => store.deleteSequence(d.id)),
                  ]);
               },
               redo: async () => {
                  // After the deletes it takes back have reached the server.
                  await store._queue.settled();
                  const { mutations } = await store._queue.runSave(() =>
                     firstValueFrom(projectsApi.insertContent(projectId, { file: restoreFile(rows) }))
                  );
                  store._schema.setSchema((s) => mutations.reduce(applySchemaMutation, s));
               },
            });
         }

         return {
            /**
             * Merge an exported project file into the open project. The server persists
             * and broadcasts the additions and returns them; they are applied here exactly
             * like a collaborator's changes, then selected so they can be moved as a unit. One undo
             * step takes all of it away again.
             */
            async importFile(file: unknown, anchor: { x: number; y: number }): Promise<number> {
               const projectId = store.projectId();
               if (!projectId) {
                  throw new Error('No project is open.');
               }
               const { mutations } = await firstValueFrom(
                  projectsApi.importInto(projectId, { file: file as ProjectExportFile, anchor })
               );
               const tableIds: string[] = [];
               const elementIds: string[] = [];
               const diagramIds: string[] = [];
               store.applyRemoteBatch(mutations);
               for (const mutation of mutations) {
                  if (mutation.kind === 'table.created') tableIds.push(mutation.table.id);
                  else if (mutation.kind === 'element.created') elementIds.push(mutation.element.id);
                  else if (mutation.kind === 'sequenceDiagram.created') diagramIds.push(mutation.diagram.id);
               }
               store.setSelection(tableIds, [], elementIds, [], [], diagramIds);
               if (store.projectId() === projectId) {
                  recordImport(projectId, { tables: tableIds, elements: elementIds, diagrams: diagramIds });
               }
               return mutations.length;
            },
         };
      })
   );
}
