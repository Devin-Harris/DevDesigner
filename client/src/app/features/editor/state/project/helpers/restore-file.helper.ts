import {
   PROJECT_EXPORT_FORMAT,
   PROJECT_EXPORT_VERSION,
   type ProjectExportFile,
   type SchemaModel,
} from '@devdesigner/shared';

/**
 * A minimal export file carrying rows to re-create with POST /projects/:id/insert-content
 * (undo of a delete): they come back under the ids written here, in one transaction.
 */
export function restoreFile(content: Partial<Omit<SchemaModel, 'viewport'>>): ProjectExportFile {
   return {
      format: PROJECT_EXPORT_FORMAT,
      version: PROJECT_EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      project: { name: 'restore', description: null, type: 'ERD' },
      schema: {
         tables: [],
         relationships: [],
         notes: [],
         elements: [],
         sequenceDiagrams: [],
         lifelines: [],
         sequenceMessages: [],
         viewport: { x: 0, y: 0, zoom: 1 },
         ...content,
      },
   };
}
