import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip as gunzipCb, gzip as gzipCb } from 'node:zlib';
import { ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  PROJECT_EXPORT_FORMAT,
  PROJECT_EXPORT_VERSION,
  type ProjectExportFile,
  type ProjectVersionKind,
  type ProjectVersionRestored,
  type ProjectVersionSummary,
  type SchemaModel,
} from '@devdesigner/shared';
import { track } from '../../platform/analytics/track';
import { projectRevision } from '../../platform/http/project-revision';
import { QuotaService } from '../../platform/quotas/quota.service';
import { RealtimePublisher } from '../../platform/realtime/realtime.publisher';
import { ImagesService } from '../canvas/images/images.service';
import { GraphLoaderService } from '../common/graph-loader.service';
import { ProjectContentService } from '../project-file/project-content.service';
import { parseProjectExport } from '../project-file/project-import.parser';
import { ProjectVersionEntity, ProjectVersionFileEntity } from './project-version.entity';
import { versionsToDrop } from './version-retention';

const gzip = promisify(gzipCb);
const gunzip = promisify(gunzipCb);

/** Named versions are kept until someone deletes them, so there is a limit to them. */
const MAX_NAMED = 100;

/** The version's own content, without the bytes of its images. */
type VersionContent = Pick<ProjectExportFile, 'format' | 'version' | 'project' | 'schema'>;

/**
 * Version history: what a project looked like before. VersionRecorder takes versions while people
 * work; a person can name one to keep it, look at it, open it as a new project, or put it back.
 * Routes have already authorized the caller for the project.
 */
@Injectable()
export class VersionsService {
  /** How long unnamed versions are kept; 0 turns recording off. */
  readonly days: number;

  constructor(
    @InjectRepository(ProjectVersionEntity) private readonly versions: Repository<ProjectVersionEntity>,
    @InjectRepository(ProjectVersionFileEntity) private readonly files: Repository<ProjectVersionFileEntity>,
    private readonly graphs: GraphLoaderService,
    private readonly images: ImagesService,
    private readonly content: ProjectContentService,
    private readonly realtime: RealtimePublisher,
    private readonly quota: QuotaService,
    config: ConfigService,
    @Optional() private readonly events?: EventEmitter2,
  ) {
    this.days = Number(config.get<number>('VERSION_HISTORY_DAYS', 30));
  }

  async list(projectId: string): Promise<ProjectVersionSummary[]> {
    const rows = await this.versions.find({ where: { projectId }, order: { createdAt: 'DESC' } });
    return rows.map(toSummary);
  }

  /** Whether the newest version already shows the project as it is. */
  async isCurrent(projectId: string): Promise<boolean> {
    const last = await this.latest(projectId);
    return last?.revision === projectRevision(projectId);
  }

  /**
   * Record the project as it is now. Returns the newest version when that already holds the same
   * content, and null for an empty project (nothing worth going back to), unless it is given a name.
   */
  async record(projectId: string, kind: ProjectVersionKind, name: string | null = null): Promise<ProjectVersionSummary | null> {
    if (kind === 'named') await this.assertNamedRoom(projectId);
    // Read before the content: a change landing in between makes the version look old, not new.
    const revision = projectRevision(projectId);
    const { project, schema } = await this.graphs.graph(projectId, 'OWNER');
    if (kind !== 'named' && isEmpty(schema)) return null;
    const content: VersionContent = {
      format: PROJECT_EXPORT_FORMAT,
      version: PROJECT_EXPORT_VERSION,
      project: { name: project.name, description: project.description, type: project.type },
      // Where someone happens to be looking is not part of what the project holds.
      schema: { ...schema, viewport: { x: 0, y: 0, zoom: 1 } },
    };
    const json = JSON.stringify(content);
    const hash = createHash('sha256').update(json).digest('hex');
    const last = await this.latest(projectId);
    if (last?.hash === hash) {
      const same = kind === 'named' && last.kind !== 'named' ? { revision, kind, name } : kind === 'named' ? null : { revision };
      if (same) {
        await this.versions.update({ id: last.id }, same);
        return toSummary({ ...last, ...same });
      }
    }
    const packed = await gzip(json);
    const files = await this.images.filesInUse(projectId);
    const saved = await this.versions.manager.transaction(async (manager) => {
      const row = await manager.save(
        manager.create(ProjectVersionEntity, {
          projectId,
          kind,
          name,
          revision,
          hash,
          content: packed,
          contentBytes: packed.length,
          tables: schema.tables.length,
          elements: schema.elements.filter((e) => e.type !== 'frame').length,
          slides: schema.elements.filter((e) => e.type === 'frame' && e.slide).length,
          sequences: schema.sequenceDiagrams.length,
          // To the millisecond (the column's own default is to the second): the order matters.
          createdAt: new Date(),
        }),
      );
      if (files.length) {
        await manager.insert(
          ProjectVersionFileEntity,
          files.map((f) => ({ versionId: row.id, imageId: f.id, sha256: f.sha256, mimeType: f.mimeType, byteSize: f.byteSize })),
        );
      }
      return row;
    });
    await this.thin(projectId);
    return toSummary(saved);
  }

  /** What the version holds, to look at it. */
  async schemaOf(projectId: string, versionId: string): Promise<SchemaModel> {
    return (await this.read(projectId, versionId)).schema;
  }

  /** The version as a project file with its images (to open it as a project of its own). */
  async file(projectId: string, versionId: string): Promise<ProjectExportFile> {
    const content = await this.read(projectId, versionId);
    const { createdAt } = await this.find(projectId, versionId);
    const files = await this.files.find({ where: { versionId } });
    const images: NonNullable<ProjectExportFile['images']> = [];
    for (const f of files) {
      const data = await this.images.storedBytes(f.sha256);
      if (data) images.push({ id: f.imageId, mimeType: f.mimeType, data: data.toString('base64') });
    }
    return { ...content, exportedAt: createdAt.toISOString(), images };
  }

  /**
   * Put the project's content back to a version. What it replaces is recorded first, so this can
   * be taken back the same way. The name, sharing and owner stay. Returns the content now in place;
   * everyone else in the project gets it live.
   */
  async restore(projectId: string, versionId: string): Promise<ProjectVersionRestored> {
    const parsed = parseProjectExport({ ...(await this.read(projectId, versionId)), exportedAt: '', images: [] });
    const files = await this.files.find({ where: { versionId } });
    const previous = await this.record(projectId, 'restore');
    const images = await this.images.storedImages(files.map((f) => ({ ...f, id: f.imageId })));
    await this.content.replace(projectId, parsed, images);
    const { schema } = await this.graphs.graph(projectId, 'OWNER');
    this.realtime.emit(projectId, { kind: 'project.replaced', schema });
    track(this.events, 'project.restored', { from: 'version' }, { projectId });
    return { schema, previousId: previous?.id ?? null };
  }

  /** Name a version to keep it; without a name it goes back to being thinned out with age. */
  async rename(projectId: string, versionId: string, name: string | null): Promise<ProjectVersionSummary> {
    const row = await this.find(projectId, versionId);
    if (name && row.kind !== 'named') await this.assertNamedRoom(projectId);
    const next = { name, kind: name ? ('named' as const) : ('auto' as const) };
    await this.versions.update({ id: versionId }, next);
    return toSummary({ ...row, ...next });
  }

  async remove(projectId: string, versionId: string): Promise<void> {
    await this.find(projectId, versionId);
    await this.drop([versionId]);
  }

  /** Let go of versions that are too old or take too much room (see versionsToDrop). */
  async thin(projectId: string, now = Date.now()): Promise<void> {
    const rows = await this.versions.find({ where: { projectId } });
    const files = rows.length ? await this.files.find({ where: { versionId: In(rows.map((r) => r.id)) } }) : [];
    const doomed = versionsToDrop(
      rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        createdAt: r.createdAt.getTime(),
        bytes: r.contentBytes,
        files: files.filter((f) => f.versionId === r.id),
      })),
      now,
      { days: this.days || 30, maxBytes: this.quota.limits.imageBytesPerProject },
    );
    await this.drop(doomed);
  }

  private async drop(ids: string[]): Promise<void> {
    if (!ids.length) return;
    const files = await this.files.find({ where: { versionId: In(ids) }, select: { versionId: true, imageId: true, sha256: true } });
    await this.versions.delete({ id: In(ids) });
    await this.images.releaseFiles(files.map((f) => f.sha256));
  }

  private latest(projectId: string): Promise<ProjectVersionEntity | null> {
    return this.versions.findOne({ where: { projectId }, order: { createdAt: 'DESC' } });
  }

  private async find(projectId: string, versionId: string): Promise<ProjectVersionEntity> {
    const row = await this.versions.findOne({ where: { id: versionId, projectId } });
    if (!row) throw new NotFoundException('This version is no longer there.');
    return row;
  }

  private async read(projectId: string, versionId: string): Promise<VersionContent> {
    const row = await this.versions.findOne({ where: { id: versionId, projectId }, select: { id: true, content: true } });
    if (!row) throw new NotFoundException('This version is no longer there.');
    return JSON.parse((await gunzip(row.content)).toString('utf8')) as VersionContent;
  }

  private async assertNamedRoom(projectId: string): Promise<void> {
    if ((await this.versions.count({ where: { projectId, kind: 'named' } })) >= MAX_NAMED) {
      throw new ForbiddenException(`A project can have at most ${MAX_NAMED} named versions. Delete some to make room.`);
    }
  }
}

function isEmpty(schema: SchemaModel): boolean {
  return !schema.tables.length && !schema.elements.length && !schema.sequenceDiagrams.length;
}

function toSummary(row: ProjectVersionEntity): ProjectVersionSummary {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    createdAt: row.createdAt.toISOString(),
    tables: row.tables,
    elements: row.elements,
    slides: row.slides,
    sequences: row.sequences,
  };
}
