import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, type EntityManager } from 'typeorm';
import {
  MAX_PROJECT_THEMES,
  PROJECT_EXPORT_FORMAT,
  type AccessLevel,
  PROJECT_EXPORT_VERSION,
  type ImportIntoProjectResponse,
  type ProjectExportFile,
  type ProjectExportImage,
  type ProjectGraphResponse,
  type ProjectSummary,
  type SchemaModel,
  type SchemaMutation,
} from '@devdesigner/shared';
import { GraphLoaderService } from '../common/graph-loader.service';
import { parseThemes, toProjectSummary } from './project.mapper';
import { RealtimePublisher } from '../../platform/realtime/realtime.publisher';
import { ElementEntity } from '../canvas/elements/element.entity';
import { TableEntity } from '../schema/tables/table.entity';
import { Project } from './project.entity';
import { CreateProjectDto } from './dto/create-project.dto';
import { UpdateProjectDto } from './dto/update-project.dto';
import { UpdateViewportDto } from './dto/update-viewport.dto';
import { UpdateHomeDto } from './dto/update-home.dto';
import { PatchThemesDto, UpdateThemesDto } from './dto/update-themes.dto';
import { parseProjectExport } from '../project-file/project-import.parser';
import {
  offsetToAnchor,
  writeImportedProject,
  writeSchemaInto,
  type ImportedImage,
} from '../project-file/project-import.writer';
import { ImagesService } from '../canvas/images/images.service';
import { bumpProjectRevision, projectRevision } from '../../platform/http/project-revision';
import { SequenceMessageEntity } from '../canvas/sequence/sequence-message.entity';
import { LifelineEntity } from '../canvas/sequence/lifeline.entity';
import { SequenceDiagramEntity } from '../canvas/sequence/sequence-diagram.entity';
import { RelationshipEntity } from '../schema/relationships/relationship.entity';
import { ProjectImageEntity } from '../canvas/images/project-image.entity';
import { applyDefined } from '../common/apply-patch';
import { QuotaService, type ImportFootprint } from '../../platform/quotas/quota.service';
import { GraphCache } from '../../platform/graph-cache/graph-cache';
import { AccessCache } from '../../collaboration/access/access-cache';
import { track } from '../../platform/analytics/track';
import { ACCOUNT_DELETED_EVENT, type AccountDeletedEvent } from '../../identity/auth/auth.types';
import { mergeThemes, readThemesJson, writeThemesJson } from './project-themes';

/**
 * Business logic for projects. Data access goes through the injected repository;
 * responses are mapped to the shared ProjectSummary / ProjectGraphResponse shapes
 * so the client consumes exactly what it is typed against.
 *
 * Authorization happens before these methods run: project routes declare
 * `@RequiresAccess` and ProjectAccessGuard resolves the caller's level once, so
 * the methods below take an already-authorized project id. List/create/import
 * are scoped by the caller's owner id instead.
 */
@Injectable()
export class ProjectsService {
  constructor(
    @InjectRepository(Project)
    private readonly projects: Repository<Project>,
    private readonly graphs: GraphLoaderService,
    private readonly dataSource: DataSource,
    private readonly realtime: RealtimePublisher,
    private readonly images: ImagesService,
    private readonly quota: QuotaService,
    private readonly graphCache: GraphCache,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() private readonly accessCache?: AccessCache,
  ) {}

  /**
   * List projects for the dashboard. An authenticated caller sees only the
   * projects they own; an anonymous caller sees only its own browser's guest
   * projects (userId is `guest:<id>`). Legacy ownerless projects are never listed.
   */
  async list(ownerId: string | null, archived = false): Promise<ProjectSummary[]> {
    if (!ownerId) {
      return [];
    }
    // Summary columns only: themesJson and the rest stay out of the dashboard list
    // (perf round 2, PS-8). Express already adds a weak ETag to the response.
    const rows = await this.projects.find({
      where: { archived, ownerId },
      order: { updatedAt: 'DESC' },
      select: {
        id: true,
        name: true,
        description: true,
        archived: true,
        type: true,
        createdAt: true,
        updatedAt: true,
        revision: true,
      },
    });
    return rows.map((row) => toProjectSummary(row));
  }

  /** The revision of every project `ownerId` owns, archived ones too (desktop sync polls it). */
  async revisions(ownerId: string | null): Promise<Record<string, number>> {
    if (!ownerId) return {};
    const rows = await this.projects.find({ where: { ownerId }, select: { id: true, revision: true } });
    return Object.fromEntries(rows.map((r) => [r.id, r.revision ?? 0]));
  }

  /** Hashes of the media this project's images use: what a pull from a server may skip. */
  localImageHashes(projectId: string): Promise<string[]> {
    return this.images.hashesOf(projectId);
  }

  /**
   * Fill in the images an export left out (`omitted`) from this project's own files.
   * Returns false when one is not here any more: the caller fetches the full file.
   */
  async fillOmittedImages(projectId: string, file: ProjectExportFile): Promise<boolean> {
    for (const image of file.images ?? []) {
      if (!image.omitted) continue;
      const bytes = image.sha256 ? await this.images.bytesInProject(projectId, image.sha256) : null;
      if (!bytes) return false;
      image.data = bytes.toString('base64');
      delete image.omitted;
      delete image.sha256;
    }
    return true;
  }

  /** Number of projects (archived or not) owned by `ownerId`. */
  countOwnedBy(ownerId: string): Promise<number> {
    return this.projects.count({ where: { ownerId } });
  }

  /**
   * Reassign every project of `fromOwner` to `toOwner`; returns how many moved.
   * Sockets that were in those projects as `fromOwner` are re-checked (and dropped).
   */
  async transferOwnership(fromOwner: string, toOwner: string): Promise<number> {
    const moved = await this.projects.find({ where: { ownerId: fromOwner }, select: { id: true } });
    const result = await this.projects.update({ ownerId: fromOwner }, { ownerId: toOwner });
    for (const { id } of moved) {
      this.realtime.accessRevoked(id);
    }
    track(this.events, 'guest.claimed', { count: result.affected ?? 0 });
    return result.affected ?? 0;
  }

  async create(dto: CreateProjectDto, ownerId: string | null): Promise<ProjectSummary> {
    requireOwner(ownerId);
    await this.quota.assertCanCreateProjects(ownerId);
    const project = this.projects.create({
      name: dto.name,
      description: dto.description ?? null,
      type: dto.type ?? 'ERD',
      // Owned by the account when signed in, else by this browser's guest id.
      ownerId,
    });
    const saved = await this.projects.save(project);
    track(this.events, 'project.created', { type: saved.type }, { projectId: saved.id });
    return toProjectSummary(saved);
  }

  /** Full project graph for initial load, as seen at the caller's (already resolved) level. */
  getGraph(id: string, accessLevel: AccessLevel): Promise<ProjectGraphResponse> {
    return this.graphs.graph(id, accessLevel);
  }

  async updateViewport(id: string, dto: UpdateViewportDto): Promise<void> {
    const result = await this.projects.update(
      { id },
      { viewportX: dto.viewportX, viewportY: dto.viewportY, zoom: dto.zoom },
    );
    if (!result.affected) {
      throw new NotFoundException(`Project ${id} not found.`);
    }
    // The viewport rides in the graph body but does not bump the revision.
    this.graphCache.updateViewport(id, { viewportX: dto.viewportX, viewportY: dto.viewportY, zoom: dto.zoom });
  }

  /** Set (or clear, with `home: null`) the project's shared home view and tell collaborators. */
  async updateHome(id: string, dto: UpdateHomeDto): Promise<void> {
    const home = dto.home ?? null;
    const result = await this.projects.update(
      { id },
      {
        homeX: home?.x ?? null,
        homeY: home?.y ?? null,
        homeZoom: home?.zoom ?? null,
      },
    );
    if (!result.affected) {
      throw new NotFoundException(`Project ${id} not found.`);
    }
    this.realtime.emit(id, { kind: 'home.updated', home });
  }

  /** Replace the project's custom theme library and tell collaborators. */
  async updateThemes(id: string, dto: UpdateThemesDto): Promise<void> {
    if (!(await this.projects.exists({ where: { id } }))) {
      throw new NotFoundException(`Project ${id} not found.`);
    }
    await writeThemesJson(this.projects.manager, id, JSON.stringify(dto.themes));
    this.realtime.emit(id, { kind: 'themes.updated', themes: dto.themes });
  }

  /**
   * Upsert and drop records of the theme library by id, leaving the others as stored
   * (perf round 2, PN-9). Collaborators get the merged library.
   */
  async patchThemes(id: string, dto: PatchThemesDto): Promise<void> {
    const themes = await this.projects.manager.transaction(async (m) => {
      if (!(await m.exists(Project, { where: { id } }))) {
        throw new NotFoundException(`Project ${id} not found.`);
      }
      const next = mergeThemes(parseThemes(await readThemesJson(m, id)), dto.upsert ?? [], dto.remove ?? []);
      if (next.length > MAX_PROJECT_THEMES) {
        throw new BadRequestException(`A project holds at most ${MAX_PROJECT_THEMES} themes and designs.`);
      }
      await writeThemesJson(m, id, JSON.stringify(next));
      return next;
    });
    this.realtime.emit(id, { kind: 'themes.updated', themes });
  }

  async update(id: string, dto: UpdateProjectDto): Promise<ProjectSummary> {
    const project = await this.findOrThrow(id);
    const wasArchived = project.archived;
    applyDefined(project, dto, ['name', 'description', 'archived', 'type']);
    const saved = await this.projects.save(project);
    // Name/description/type/archived ride in the graph's project summary.
    bumpProjectRevision(id);
    this.realtime.accessChanged(id);
    if (saved.archived !== wasArchived)
      track(this.events, 'project.archived', { archived: saved.archived }, { projectId: id });
    return toProjectSummary(saved);
  }

  async duplicate(id: string): Promise<ProjectSummary> {
    const source = await this.findOrThrow(id);
    if (source.ownerId) await this.quota.assertCanCreateProjects(source.ownerId);
    const copy = this.projects.create({
      name: `${source.name} (copy)`,
      description: source.description,
      type: source.type,
      ownerId: source.ownerId,
      archived: false,
      viewportX: source.viewportX,
      viewportY: source.viewportY,
      zoom: source.zoom,
      homeX: source.homeX,
      homeY: source.homeY,
      homeZoom: source.homeZoom,
    });
    const saved = await this.projects.save(copy);
    const themesJson = await readThemesJson(this.projects.manager, id);
    if (themesJson) await writeThemesJson(this.projects.manager, saved.id, themesJson);
    track(this.events, 'project.duplicated', { type: saved.type }, { projectId: saved.id });
    // NOTE: deep-copies only the project row for now. Tables, columns,
    // relationships, and notes are copied once those modules exist (Phase 2+).
    return toProjectSummary(saved);
  }

  /**
   * Portable snapshot of a project for download. Anyone who can read the project
   * can export it (a view-only share link included, since they already see all of it).
   */
  async exportProject(
    id: string,
    accessLevel: AccessLevel,
    omitImages: ReadonlySet<string> = new Set(),
  ): Promise<ProjectExportFile> {
    const { project, schema } = await this.graphs.graph(id, accessLevel);
    const images = await this.images.exportForProject(id, omitImages);
    track(this.events, 'project.exported', { images: images.length }, { projectId: id });
    return {
      format: PROJECT_EXPORT_FORMAT,
      version: PROJECT_EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      project: { name: project.name, description: project.description, type: project.type },
      schema,
      images,
    };
  }

  /**
   * Create a new project from an exported file. The importer (account or guest id)
   * owns the result, so a file moves freely between accounts
   * and devices. All-or-nothing: a failure rolls back and leaves no partial project.
   */
  /**
   * A failed import wrote no rows: drop the files stored for it that nothing else
   * uses, then rethrow (security round 2, DS-3: they used to stay on disk forever).
   */
  private releaseOnFailure(images: ReadonlyArray<{ sha256?: string | null }>) {
    return async (err: unknown): Promise<never> => {
      await this.images.releaseFiles(images.map((i) => i.sha256).filter((h): h is string => !!h));
      throw err;
    };
  }

  async importProject(raw: unknown, ownerId: string | null): Promise<ProjectSummary> {
    requireOwner(ownerId);
    await this.quota.assertCanCreateProjects(ownerId);
    const parsed = parseProjectExport(raw);
    const decoded = this.decodeImages(parsed.images);
    const footprint = importFootprint(parsed.schema, decoded);
    this.quota.assertImportFits(footprint);
    await this.quota.assertImageRoom(null, footprint.imageBytes, ownerId);
    const images = await this.images.storeImported(decoded);
    const saved = await this.dataSource
      .transaction((manager) => writeImportedProject(manager, parsed, ownerId, images))
      .catch(this.releaseOnFailure(images));
    track(
      this.events,
      'project.imported',
      { ...importCounts(parsed.schema, images.length), into: false },
      { projectId: saved.id },
    );
    return toProjectSummary(saved);
  }

  /**
   * Merge an exported file into an EXISTING project (needs write access). Content
   * gets fresh ids, is shifted so its top-left sits at `anchor`, and is stacked
   * above existing shapes. The additions are broadcast to collaborators and also
   * returned so the importing tab can apply them without a reload.
   */
  async importIntoProject(
    projectId: string,
    body: unknown,
    { restore = false }: { restore?: boolean } = {},
  ): Promise<ImportIntoProjectResponse> {
    const { file, anchor, linkExisting, joinPresentations } = (body ?? {}) as {
      file?: unknown;
      joinPresentations?: unknown;
      anchor?: { x?: unknown; y?: unknown };
      linkExisting?: unknown;
    };
    const parsed = parseProjectExport(file);
    // POST /insert-content (undo of a delete, batch creates) keeps ids, place and stacking (perf
    // round 2, RP2.2). Client ids are what single creates accept too: UUIDs, refused when taken.
    if (restore) assertRestorableIds(parsed.schema);
    const { dx, dy } =
      !restore && anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y)
        ? offsetToAnchor(parsed.schema, { x: anchor.x as number, y: anchor.y as number })
        : { dx: 0, dy: 0 };
    const decoded = this.decodeImages(parsed.images);
    const footprint = importFootprint(parsed.schema, decoded);
    this.quota.assertImportFits(footprint);
    await this.quota.assertProjectRoom(projectId, footprint);
    await this.quota.assertImageRoom(projectId, await this.images.newBytes(projectId, decoded));
    const images = await this.images.storeImported(decoded);
    const added = await this.dataSource.transaction(async (manager) => {
      // Optionally let slide ownership / arrow bindings point at content already here.
      const linked =
        linkExisting === true || restore
          ? {
              elementIds: new Set(
                (
                  await manager.find(ElementEntity, { where: { projectId }, select: { id: true } })
                ).map((e) => e.id),
              ),
              tableIds: new Set(
                (
                  await manager.find(TableEntity, { where: { projectId }, select: { id: true } })
                ).map((t) => t.id),
              ),
              // A restored table's foreign keys to the project's other tables come back too.
              ...(restore
                ? { columnIds: await projectColumnIds(manager, projectId) }
                : {}),
            }
          : undefined;
      return writeSchemaInto(manager, projectId, parsed.schema, {
        dx,
        dy,
        stackAboveExisting: !restore,
        images,
        linkExisting: linked,
        joinPresentations: joinPresentations === true,
        keepIds: restore,
      });
    })
      .catch((err: unknown) => {
        if (restore && /UNIQUE constraint failed|PRIMARY/i.test(String((err as Error)?.message))) {
          throw new ConflictException('Some of these items already exist, so they cannot be restored.');
        }
        throw err;
      })
      .catch(this.releaseOnFailure(images));
    // Parents before children so peers never see a dangling reference.
    const mutations: SchemaMutation[] = [
      ...added.tables.map((table): SchemaMutation => ({ kind: 'table.created', table })),
      ...added.relationships.map((relationship): SchemaMutation => ({
        kind: 'relationship.created',
        relationship,
      })),
      ...added.elements.map((element): SchemaMutation => ({ kind: 'element.created', element })),
      ...added.sequenceDiagrams.map((diagram): SchemaMutation => ({
        kind: 'sequenceDiagram.created',
        diagram,
      })),
      ...added.lifelines.map((lifeline): SchemaMutation => ({
        kind: 'lifeline.created',
        lifeline,
      })),
      ...added.sequenceMessages.map((message): SchemaMutation => ({
        kind: 'message.created',
        message,
      })),
    ];
    this.realtime.emitMany(projectId, mutations);
    track(
      this.events,
      'project.imported',
      { ...importCounts(parsed.schema, images.length), into: true },
      { projectId },
    );
    return { mutations };
  }

  /**
   * Make this project an exact mirror of an exported file (desktop sync): ALL of its
   * content is replaced and every id is kept as written, so the same project on two
   * servers shares ids. The project keeps its own id, owner and share links.
   * Collaborators receive one `project.replaced` carrying the new schema. Returns the
   * project's revision after the write. Ids already used by another project on this
   * server are refused (409).
   */
  async mirrorProjectContent(
    projectId: string,
    raw: unknown,
    opts: { silent?: boolean } = {},
  ): Promise<{ revision: number }> {
    const parsed = parseProjectExport(raw);
    const decoded = this.decodeImages(parsed.images);
    const footprint = importFootprint(parsed.schema, decoded);
    // The replacement must fit like any import (security round 2, AZ-3 / DS-3); the
    // project's current content is not counted since it is about to go.
    this.quota.assertImportFits(footprint);
    await this.quota.assertReplacementImageRoom(projectId, footprint.imageBytes);
    const images = await this.images.storeImported(decoded);
    const { schema } = parsed;
    /** Media files the old content used: released once nothing points at them. */
    const replacedFiles: string[] = [];
    await this.dataSource
      .transaction(async (manager) => {
        const old = await manager.find(ProjectImageEntity, {
          where: { projectId },
          select: { id: true, sha256: true, location: true },
        });
        for (const row of old) if (row.location === 'media' && row.sha256) replacedFiles.push(row.sha256);
        // Children before parents (arrows bind to tables; messages hang off lifelines).
        for (const entity of [
          ElementEntity,
          SequenceMessageEntity,
          LifelineEntity,
          SequenceDiagramEntity,
          RelationshipEntity,
          TableEntity,
          ProjectImageEntity,
        ]) {
          await manager.delete(entity, { projectId });
        }
        await manager.update(
          Project,
          { id: projectId },
          {
            name: parsed.name,
            description: parsed.description,
            type: parsed.type,
            homeX: schema.home?.x ?? null,
            homeY: schema.home?.y ?? null,
            homeZoom: schema.home?.zoom ?? null,
          },
        );
        await writeThemesJson(manager, projectId, schema.themes?.length ? JSON.stringify(schema.themes) : null);
        await writeSchemaInto(manager, projectId, schema, { images, keepIds: true, keepImageIds: true });
      })
      .catch(async (err: unknown) => {
        // Nothing was written: drop the files stored for it that nothing else uses.
        await this.images.releaseFiles(images.map((i) => i.sha256).filter((h): h is string => !!h));
        if (/UNIQUE constraint failed|PRIMARY/i.test(String((err as Error)?.message))) {
          throw new ConflictException(
            'Some items in this file already exist in another project on this server, so it cannot be mirrored here.',
          );
        }
        throw err;
      });
    void this.images.releaseFiles(replacedFiles);
    // Child ids that left the project must not keep resolving to it.
    this.accessCache?.invalidateProject(projectId);
    this.graphCache.invalidateProject(projectId);
    if (opts.silent) {
      // Desktop mirror refresh: the open editor already has these changes (relayed live).
      bumpProjectRevision(projectId);
      return { revision: projectRevision(projectId) };
    }
    const graph = await this.graphs.graph(projectId, 'OWNER');
    // Emitting bumps the revision, so read it afterwards.
    this.realtime.emit(projectId, { kind: 'project.replaced', schema: graph.schema });
    track(
      this.events,
      'project.imported',
      { ...importCounts(schema, images.length), into: true },
      { projectId },
    );
    return { revision: projectRevision(projectId) };
  }

  /** Account deletion: every project the account owns goes with it (cascades take the content). */
  @OnEvent(ACCOUNT_DELETED_EVENT, { suppressErrors: false })
  async removeAllOwnedBy({ userId }: AccountDeletedEvent): Promise<void> {
    const owned = await this.projects.find({ where: { ownerId: userId }, select: { id: true } });
    for (const { id } of owned) {
      await this.remove(id);
    }
  }

  async remove(id: string): Promise<void> {
    const result = await this.projects.delete({ id });
    if (!result.affected) {
      throw new NotFoundException(`Project ${id} not found.`);
    }
    // Any tag issued before the delete must never match again.
    bumpProjectRevision(id);
    this.graphCache.invalidateProject(id);
    // Collaborators still in the room lose access with the project.
    this.realtime.accessRevoked(id);
    track(this.events, 'project.deleted', {}, { projectId: id });
  }

  /** Validate (type, size, magic bytes; SVG sanitized) and decode the images embedded in an import file. */
  private decodeImages(images: ProjectExportImage[]): ImportedImage[] {
    return images.map((img) => ({
      id: img.id,
      mimeType: img.mimeType,
      data: this.images.validate(img.mimeType, img.data),
    }));
  }

  private async findOrThrow(id: string): Promise<Project> {
    const project = await this.projects.findOne({ where: { id } });
    if (!project) {
      throw new NotFoundException(`Project ${id} not found.`);
    }
    return project;
  }
}

/** What an import file adds, for the quotas (media bytes before any dedup). */
function importFootprint(
  schema: { tables: unknown[]; elements: unknown[] },
  images: ImportedImage[],
): ImportFootprint {
  return {
    tables: schema.tables.length,
    elements: schema.elements.length,
    images: images.length,
    imageBytes: images.reduce((sum, img) => sum + img.data.length, 0),
  };
}

/**
 * Every new project needs an owner: an account, or this browser's guest id. An
 * ownerless project would be quarantined at once (security M-1), so refuse it.
 */
function requireOwner(ownerId: string | null): asserts ownerId is string {
  if (!ownerId) {
    throw new UnauthorizedException('Sign in (or send an X-Guest-Id) to create a project.');
  }
}

/** Sizes of an imported file for analytics (counts only, never content). */
function importCounts(
  schema: { tables: unknown[]; elements: unknown[]; sequenceDiagrams?: unknown[] },
  images: number,
): { tables: number; elements: number; sequenceDiagrams: number; images: number } {
  return {
    tables: schema.tables.length,
    elements: schema.elements.length,
    sequenceDiagrams: schema.sequenceDiagrams?.length ?? 0,
    images,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every row id a keep-ids import would write must be a UUID, as single creates require. */
export function assertRestorableIds(schema: SchemaModel): void {
  const ids = [
    ...schema.tables.flatMap((t) => [t.id, ...t.columns.map((c) => c.id), ...(t.indexes ?? []).map((i) => i.id)]),
    ...schema.relationships.map((r) => r.id),
    ...schema.elements.map((e) => e.id),
    ...schema.sequenceDiagrams.map((d) => d.id),
    ...schema.lifelines.map((l) => l.id),
    ...schema.sequenceMessages.map((m) => m.id),
  ];
  const bad = ids.find((id) => typeof id !== 'string' || !UUID.test(id));
  if (bad !== undefined) throw new BadRequestException(`keepIds: "${String(bad)}" is not a UUID.`);
  if (new Set(ids).size !== ids.length) throw new BadRequestException('keepIds: an id appears twice.');
}

/** Ids of every column of the project's tables. */
export async function projectColumnIds(manager: EntityManager, projectId: string): Promise<Set<string>> {
  const rows = (await manager.query(
    'SELECT c.id AS id FROM columns c JOIN tables t ON t.id = c."tableId" WHERE t."projectId" = ?',
    [projectId],
  )) as Array<{ id: string }>;
  return new Set(rows.map((r) => r.id));
}
