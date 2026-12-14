// Many new rows in one request: POST /projects/:id/insert-content creates them under
// the ids given here (client UUIDs), with the import path's validation and quotas, in
// one transaction (perf round 2, RP2.6 / PM-6, PM-11). References to items already in
// the project (bindings, slide ownership, foreign keys) are kept.

import { randomUUID } from 'node:crypto';
import {
  PROJECT_EXPORT_FORMAT,
  PROJECT_EXPORT_VERSION,
  type ImportIntoProjectResponse,
  type ProjectExportFile,
  type ProjectExportImage,
  type SchemaModel,
  type SchemaMutation,
} from '@devdesigner/shared';
import type { DevDesignerApi } from './api';

export function emptyFile(schema: Partial<SchemaModel>, images: ProjectExportImage[] = []): ProjectExportFile {
  return {
    format: PROJECT_EXPORT_FORMAT,
    version: PROJECT_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    project: { name: 'Copy', description: null, type: 'ERD' },
    schema: {
      tables: [],
      relationships: [],
      notes: [],
      elements: [],
      sequenceDiagrams: [],
      lifelines: [],
      sequenceMessages: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      home: null,
      ...schema,
    },
    ...(images.length ? { images } : {}),
  };
}

export const newId = (): string => randomUUID();

/** The z-index above everything stacked on the canvas (elements and sequence diagrams share one order). */
export function topZ(schema: SchemaModel): number {
  let top = -1;
  for (const e of schema.elements) top = Math.max(top, e.zIndex ?? 0);
  for (const d of schema.sequenceDiagrams) top = Math.max(top, d.zIndex ?? 0);
  return top;
}

export async function insertContent(api: DevDesignerApi, projectId: string, schema: Partial<SchemaModel>): Promise<SchemaMutation[]> {
  const res = await api.post<ImportIntoProjectResponse>(`/projects/${projectId}/insert-content`, { file: emptyFile(schema) });
  return res.mutations;
}
