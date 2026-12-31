import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DataSource } from 'typeorm';
import type { ProjectExportFile, SchemaModel } from '@devdesigner/shared';
import { GraphCache } from '../../platform/graph-cache/graph-cache';
import { sqliteRevisionStore } from '../../platform/graph-cache/revision-store';
import { setRevisionStore } from '../../platform/http/project-revision';
import { QuotaService } from '../../platform/quotas/quota.service';
import { RealtimePublisher } from '../../platform/realtime/realtime.publisher';
import { ElementEntity } from '../canvas/elements/element.entity';
import { ImagesService } from '../canvas/images/images.service';
import { ProjectImageEntity } from '../canvas/images/project-image.entity';
import type { MediaStore } from '../canvas/images/storage/media-store';
import { LifelineEntity } from '../canvas/sequence/lifeline.entity';
import { SequenceDiagramEntity } from '../canvas/sequence/sequence-diagram.entity';
import { SequenceMessageEntity } from '../canvas/sequence/sequence-message.entity';
import { GraphLoaderService } from '../common/graph-loader.service';
import { ProjectContentService } from '../project-file/project-content.service';
import { Project } from '../projects/project.entity';
import { ProjectsService } from '../projects/projects.service';
import { TrashService } from '../projects/trash.service';
import { RelationshipEntity } from '../schema/relationships/relationship.entity';
import { TableEntity } from '../schema/tables/table.entity';
import { ProjectVersionEntity, ProjectVersionFileEntity } from './project-version.entity';
import { VersionsService } from './versions.service';

export const OWNER = 'guest:owner';
export const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** The media store as a map, to see which files are still there. */
export function memoryStore(): MediaStore & { files: Map<string, Buffer> } {
  const files = new Map<string, Buffer>();
  return {
    kind: 'memory',
    files,
    put: async (sha: string, data: Buffer) => void files.set(sha, data),
    size: async (sha: string) => files.get(sha)?.length ?? null,
    read: async (sha: string) => files.get(sha) ?? Promise.reject(new Error('missing')),
    delete: async (sha: string) => void files.delete(sha),
  } as unknown as MediaStore & { files: Map<string, Buffer> };
}

/** The project services on a real in-memory database. */
export async function projectServices(env: Record<string, unknown> = {}) {
  const ds = new DataSource({
    type: 'better-sqlite3',
    database: ':memory:',
    entities: [__dirname + '/../../**/*.entity.ts'],
    synchronize: true,
  });
  await ds.initialize();
  setRevisionStore(
    sqliteRevisionStore((ds.driver as unknown as { databaseConnection: Parameters<typeof sqliteRevisionStore>[0] }).databaseConnection),
  );
  const config = new ConfigService(env);
  const events = new EventEmitter2();
  const store = memoryStore();
  const repo = <T extends object>(e: new () => T) => ds.getRepository(e);
  const realtime = new RealtimePublisher(events);
  const quota = new QuotaService(ds, config);
  const graphCache = new GraphCache(config, events);
  const images = new ImagesService(repo(ProjectImageEntity), repo(ElementEntity), quota, store);
  const graphs = new GraphLoaderService(
    repo(Project),
    repo(TableEntity),
    repo(RelationshipEntity),
    repo(ElementEntity),
    repo(SequenceDiagramEntity),
    repo(LifelineEntity),
    repo(SequenceMessageEntity),
  );
  const content = new ProjectContentService(ds, images, graphCache);
  const projects = new ProjectsService(repo(Project), graphs, ds, realtime, images, quota, graphCache, content, events);
  const trash = new TrashService(repo(Project), projects, quota, realtime, config, events);
  const versions = new VersionsService(
    repo(ProjectVersionEntity),
    repo(ProjectVersionFileEntity),
    graphs,
    images,
    content,
    realtime,
    quota,
    config,
    events,
  );
  return {
    ds,
    events,
    store,
    images,
    graphs,
    projects,
    trash,
    versions,
    close: async () => {
      setRevisionStore(null);
      await ds.destroy();
    },
  };
}

/** A project file: one table, one picture and one shape. */
export function sampleFile(): ProjectExportFile {
  const element = (id: string, more: object) => ({
    id,
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    angle: 0,
    zIndex: 0,
    strokeColor: '#000000',
    backgroundColor: 'transparent',
    fillStyle: 'none',
    strokeWidth: 1,
    strokeStyle: 'solid',
    opacity: 100,
    ...more,
  });
  return {
    format: 'devdesigner-project',
    version: 1,
    exportedAt: new Date().toISOString(),
    project: { name: 'Shop', description: null, type: 'ERD' },
    schema: {
      tables: [
        {
          id: 't1',
          name: 'users',
          x: 0,
          y: 0,
          columns: [
            {
              id: 'c1',
              name: 'id',
              dataType: { name: 'INT' },
              isPrimaryKey: true,
              isNullable: false,
              isUnique: false,
              isAutoIncrement: false,
              order: 0,
            },
          ],
          indexes: [],
        },
      ],
      relationships: [],
      elements: [element('e1', { type: 'rectangle' }), element('e2', { type: 'image', fileId: 'f1', zIndex: 1 })],
      sequenceDiagrams: [],
      lifelines: [],
      sequenceMessages: [],
      notes: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    } as unknown as SchemaModel,
    images: [{ id: 'f1', mimeType: 'image/png', data: PNG }],
  };
}
