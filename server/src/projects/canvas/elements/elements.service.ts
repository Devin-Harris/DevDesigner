import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { CanvasElementModel, MorphBy, SlideConfig } from '@devdesigner/shared';
import { MORPH_BY_OPTIONS, gridTextError, isEmbedUrl, isOwnOriginEmbed } from '@devdesigner/shared';
import { Project } from '../../projects/project.entity';
import { AccessService, bindingRefs, mergeRefs, type ProjectRefs } from '../../../collaboration/access/access.service';
import { applyDefined } from '../../common/apply-patch';
import { RealtimePublisher } from '../../../platform/realtime/realtime.publisher';
import { ImagesService } from '../images/images.service';
import { QuotaService } from '../../../platform/quotas/quota.service';
import { ElementEntity } from './element.entity';
import { focusColumn, toElementModel } from './element.mapper';
import { CreateElementDto } from './dto/create-element.dto';
import { UpdateElementDto } from './dto/update-element.dto';
import { SlideDto } from './dto/slide.dto';
import { knownFields, validated } from '../../common/validators';
import { instanceToPlain } from 'class-transformer';
import { UpdateElementPositionDto } from './dto/update-element-position.dto';
import { ReorderElementsDto } from './dto/reorder-elements.dto';

/**
 * Business logic for canvas drawing elements (the excalidraw-style layer). Mirrors
 * the tables service: every mutation authorizes through the policy layer first,
 * then broadcasts the persisted change to the project's realtime room so peers
 * converge (server-authoritative sync). The parent projectId rides in the path so
 * ancestry resolution stays a single cheap query (BUILD_INSTRUCTIONS.md section 7).
 */
@Injectable()
export class ElementsService {
  constructor(
    @InjectRepository(ElementEntity)
    private readonly elements: Repository<ElementEntity>,
    @InjectRepository(Project)
    private readonly projects: Repository<Project>,
    private readonly access: AccessService,
    private readonly realtime: RealtimePublisher,
    private readonly images: ImagesService,
    private readonly quota: QuotaService,
  ) {}

  async create(
    projectId: string,
    dto: CreateElementDto,
  ): Promise<CanvasElementModel> {
    await this.access.assertRefsInProject(elementRefs(dto), projectId);
    // The access guard already proved the project exists (perf round 2, PS-13).
    await this.quota.assertProjectRoom(projectId, { elements: 1 });
    assertGridText(dto.type, dto.text);
    if (dto.type === 'embed') {
      assertEmbedUrl(dto.text);
      // A live frame's snapshot must be a file uploaded to THIS project.
      if (dto.fileId && !(await this.images.existsInProject(dto.fileId, projectId))) {
        throw new BadRequestException('Live frame snapshots must be uploaded to this project.');
      }
    }
    if (dto.type === 'image') {
      // An image element must point at a file uploaded to THIS project.
      const owned = dto.fileId
        ? await this.images.existsInProject(dto.fileId, projectId)
        : false;
      if (!owned) {
        throw new BadRequestException('Image elements need an image uploaded to this project.');
      }
    }
    // A client-chosen id must be new: `save` would otherwise update the existing row.
    if (dto.id && (await this.elements.exists({ where: { id: dto.id } }))) {
      throw new ConflictException(`Element ${dto.id} already exists.`);
    }
    const element = this.elements.create({
      ...(dto.id ? { id: dto.id } : {}),
      projectId,
      type: dto.type,
      x: dto.x,
      y: dto.y,
      width: dto.width,
      height: dto.height,
      angle: dto.angle ?? 0,
      strokeColor: dto.strokeColor,
      backgroundColor: dto.backgroundColor ?? null,
      fillStyle: dto.fillStyle,
      strokeWidth: dto.strokeWidth,
      strokeStyle: dto.strokeStyle,
      opacity: dto.opacity,
      strokeOpacity: dto.strokeOpacity ?? 100,
      fillOpacity: dto.fillOpacity ?? 100,
      zIndex: dto.zIndex ?? (await this.nextZIndex(projectId)),
      cornerRadius: dto.cornerRadius ?? null,
      cornerRadiiJson: dto.cornerRadii ? JSON.stringify(dto.cornerRadii) : null,
      ellipticCorners: dto.ellipticCorners ?? null,
      elbow: dto.elbow ?? null,
      clipContent: dto.clipContent ?? null,
      scrollable: dto.scrollable ?? null,
      scrollPadding: dto.scrollPadding ?? null,
      pointsJson: dto.points ? JSON.stringify(dto.points) : null,
      text: dto.text ?? null,
      fontSize: dto.fontSize ?? null,
      fontFamily: dto.fontFamily ?? null,
      bold: dto.bold ?? null,
      aboveTables: dto.aboveTables ?? null,
      italic: dto.italic ?? null,
      lineHeight: dto.lineHeight ?? null,
      wrap: dto.wrap ?? null,
      runsJson: dto.runs?.length ? JSON.stringify(dto.runs) : null,
      textAlign: dto.textAlign ?? null,
      verticalAlign: dto.verticalAlign ?? null,
      startBindingKind: dto.startBinding?.targetKind ?? null,
      startBindingId: dto.startBinding?.targetId ?? null,
      endBindingKind: dto.endBinding?.targetKind ?? null,
      endBindingId: dto.endBinding?.targetId ?? null,
      startBindingFocus: focusColumn(dto.startBinding),
      endBindingFocus: focusColumn(dto.endBinding),
      startArrowhead: dto.startArrowhead ?? null,
      endArrowhead: dto.endArrowhead ?? null,
      curvature: dto.curvature ?? null,
      fileId: dto.type === 'image' || dto.type === 'embed' ? (dto.fileId ?? null) : null,
      mediaJson: dto.type === 'image' && dto.media ? JSON.stringify(dto.media) : null,
      language: dto.type === 'code' ? (dto.language ?? 'typescript') : null,
      fileName: dto.type === 'code' ? dto.fileName?.trim() || null : null,
      diffText: dto.type === 'code' ? (dto.diffText ?? null) : null,
      diffView: dto.type === 'code' ? (dto.diffView ?? null) : null,
      diffSplit: dto.type === 'code' ? (dto.diffSplit ?? null) : null,
      diffShowWhitespace: dto.type === 'code' ? (dto.diffShowWhitespace ?? null) : null,
      expandedHeight: dto.type === 'code' ? (dto.expandedHeight ?? null) : null,
      slideJson: dto.type === 'frame' && dto.slide ? JSON.stringify(cleanSlide(dto.slide)) : null,
      morphId: dto.morphId ?? null,
      morphIn: dto.morphIn ?? null,
      morphOut: dto.morphOut ?? null,
      placeholderJson: dto.placeholder ? JSON.stringify(dto.placeholder) : null,
      overrides: dto.overrides ?? null,
      step: dto.step ?? null,
      // A slide frame is never itself on a slide; a plain frame (clipping, scrollable) can be.
      slideId: dto.type === 'frame' && dto.slide ? null : (dto.slideId ?? null),
    });
    const saved = await this.elements.save(element);
    const model = toElementModel(saved);
    this.realtime.emit(projectId, { kind: 'element.created', element: model });
    return model;
  }

  async update(
    projectId: string,
    elementId: string,
    dto: UpdateElementDto,
  ): Promise<CanvasElementModel> {
    await this.access.assertRefsInProject(elementRefs(dto), projectId);
    const element = await this.findOrThrow(projectId, elementId);
    if (dto.text !== undefined) assertGridText(element.type, dto.text);
    if (element.type === 'embed' && dto.text !== undefined) {
      assertEmbedUrl(dto.text);
    }
    if (element.type === 'embed' && dto.fileId !== undefined) {
      if (dto.fileId && !(await this.images.existsInProject(dto.fileId, projectId))) {
        throw new BadRequestException('Live frame snapshots must be uploaded to this project.');
      }
      element.fileId = dto.fileId || null;
    }
    applyElementPatch(element, dto);
    await this.elements.save(element);
    const model = toElementModel(element);
    this.realtime.emit(projectId, { kind: 'element.updated', element: model });
    return model;
  }

  async updatePosition(
    projectId: string,
    elementId: string,
    dto: UpdateElementPositionDto,
  ): Promise<void> {
    const patch: Partial<ElementEntity> = {};
    if (dto.x !== undefined) {
      patch.x = dto.x;
    }
    if (dto.y !== undefined) {
      patch.y = dto.y;
    }
    if (dto.points !== undefined) {
      patch.pointsJson = JSON.stringify(dto.points);
    }
    const result = await this.elements.update({ id: elementId, projectId }, patch);
    if (!result.affected) {
      throw new NotFoundException(`Element ${elementId} not found.`);
    }
    this.realtime.emit(projectId, {
      kind: 'element.moved',
      elementId,
      x: dto.x,
      y: dto.y,
      points: dto.points,
    });
  }

  async reorder(
    projectId: string,
    dto: ReorderElementsDto,
  ): Promise<void> {
    // Position in the list is the new zIndex (a repeated id keeps its last position).
    const wanted = new Map(dto.orderedElementIds.map((id, index) => [id, index]));
    // One transaction (one commit), touching only this project's rows whose index moved.
    await this.elements.manager.transaction(async (m) => {
      const rows = await m.find(ElementEntity, {
        where: { projectId },
        select: { id: true, zIndex: true },
      });
      for (const row of rows) {
        const zIndex = wanted.get(row.id);
        if (zIndex !== undefined && zIndex !== row.zIndex) {
          await m.update(ElementEntity, { id: row.id, projectId }, { zIndex });
        }
      }
    });
    this.realtime.emit(projectId, {
      kind: 'element.reordered',
      orderedElementIds: dto.orderedElementIds,
    });
  }

  async remove(
    projectId: string,
    elementId: string,
  ): Promise<void> {
    const result = await this.elements.delete({ id: elementId, projectId });
    if (!result.affected) {
      throw new NotFoundException(`Element ${elementId} not found.`);
    }
    this.realtime.emit(projectId, { kind: 'element.deleted', elementId });
  }

  /** Next stacking index for a project (max existing + 1, or 0). */
  private async nextZIndex(projectId: string): Promise<number> {
    const top = await this.elements.findOne({
      where: { projectId },
      order: { zIndex: 'DESC' },
      select: { id: true, zIndex: true },
    });
    return top ? top.zIndex + 1 : 0;
  }

  /**
   * Rows are always looked up inside the project the access guard resolved, never by
   * id alone (security round 2, AZ-4): a stale id -> project mapping can then at worst
   * answer 404, never reach another project's row.
   */
  private async findOrThrow(projectId: string, elementId: string): Promise<ElementEntity> {
    const element = await this.elements.findOne({ where: { id: elementId, projectId } });
    if (!element) {
      throw new NotFoundException(`Element ${elementId} not found.`);
    }
    return element;
  }
}

/** The app's and the API's own origins, which live frames may not show (set at boot). */
let ownOrigins: string[] = [];

/** Set from CORS_ORIGIN, PUBLIC_APP_URL and PUBLIC_API_URL (main.ts). */
export function configureEmbedOrigins(origins: Array<string | null | undefined>): void {
  ownOrigins = origins.flatMap((o) => (o ?? '').split(',')).map((o) => o.trim()).filter(Boolean);
}

/**
 * A live frame's URL (`text`) must be empty or a plain http(s) address (no javascript:/
 * data: frames), and not on the app's or API's own origin (security round 2, CL-4).
 */
export function assertEmbedUrl(url: string | null | undefined): void {
  if (url && !isEmbedUrl(url)) {
    throw new BadRequestException('Live frame URLs must start with http:// or https://.');
  }
  if (url && isOwnOriginEmbed(url, ownOrigins)) {
    throw new BadRequestException("A live frame can't show DevDesigner itself.");
  }
}

/** A grid's stored JSON may only carry valid cell colors (security round 2, CL-7). */
export function assertGridText(type: string, text: string | null | undefined): void {
  if (type !== 'grid') return;
  const error = gridTextError(text);
  if (error) throw new BadRequestException(error);
}

/** What an element write points at: its slide frame and its arrow bindings (security L-7). */
export function elementRefs(dto: Pick<UpdateElementDto, 'slideId' | 'startBinding' | 'endBinding'>): ProjectRefs {
  return mergeRefs({ element: [dto.slideId] }, bindingRefs(dto.startBinding, dto.endBinding));
}

/** Apply an update DTO onto an entity, translating points/bindings to columns. */
export function applyElementPatch(element: ElementEntity, dto: UpdateElementDto): void {
  const scalarKeys = [
    'x',
    'y',
    'width',
    'height',
    'angle',
    'strokeColor',
    'strokeWidth',
    'strokeStyle',
    'fillStyle',
    'opacity',
    'strokeOpacity',
    'fillOpacity',
    'zIndex',
    'cornerRadius',
    'ellipticCorners',
    'elbow',
    'clipContent',
    'scrollable',
    'scrollPadding',
    'fontSize',
    'fontFamily',
    'bold',
    'aboveTables',
    'italic',
    'lineHeight',
    'wrap',
    'textAlign',
    'verticalAlign',
    'startArrowhead',
    'endArrowhead',
    'curvature',
    'language',
    // Nullable fields: a present value sets it, null clears it.
    'backgroundColor',
    'text',
    'groupId',
    'overrides',
    'morphIn',
    'morphOut',
    'morphId',
    'step',
    'slideId',
  ] as const;
  // Each key maps to an identically-named column of the matching type.
  applyDefined(element, dto, scalarKeys);
  if (dto.expandedHeight !== undefined && element.type === 'code') {
    element.expandedHeight = dto.expandedHeight;
  }
  if (dto.diffText !== undefined && element.type === 'code') {
    element.diffText = dto.diffText;
  }
  if (dto.diffShowWhitespace !== undefined && element.type === 'code') {
    element.diffShowWhitespace = dto.diffShowWhitespace;
  }
  if (dto.diffSplit !== undefined && element.type === 'code') {
    element.diffSplit = dto.diffSplit;
  }
  if (dto.diffView !== undefined && element.type === 'code') {
    element.diffView = dto.diffView;
  }
  if (dto.fileName !== undefined && element.type === 'code') {
    element.fileName = dto.fileName.trim() || null;
  }
  if (dto.points !== undefined) {
    element.pointsJson = JSON.stringify(dto.points);
  }
  if (dto.cornerRadii !== undefined) {
    element.cornerRadiiJson = dto.cornerRadii ? JSON.stringify(dto.cornerRadii) : null;
  }
  if (dto.runs !== undefined) {
    element.runsJson = dto.runs?.length ? JSON.stringify(dto.runs) : null;
  }
  if (dto.slide !== undefined && element.type === 'frame') {
    element.slideJson = dto.slide ? JSON.stringify(cleanSlide(dto.slide)) : null;
  } else if (dto.slidePatch && element.type === 'frame') {
    element.slideJson = JSON.stringify(cleanSlide(mergeSlidePatch(element.slideJson, dto.slidePatch)));
  }
  if (dto.media !== undefined && element.type === 'image') {
    element.mediaJson = dto.media ? JSON.stringify(dto.media) : null;
  }
  if (dto.placeholder !== undefined) {
    element.placeholderJson = dto.placeholder ? JSON.stringify(dto.placeholder) : null;
  }
  if (dto.startBinding !== undefined) {
    element.startBindingKind = dto.startBinding?.targetKind ?? null;
    element.startBindingId = dto.startBinding?.targetId ?? null;
    element.startBindingFocus = focusColumn(dto.startBinding);
  }
  if (dto.endBinding !== undefined) {
    element.endBindingKind = dto.endBinding?.targetKind ?? null;
    element.endBindingId = dto.endBinding?.targetId ?? null;
    element.endBindingFocus = focusColumn(dto.endBinding);
  }
}

/** Drop malformed per-object "animate by" entries (the DTO only checks it is an object). */
/**
 * A slide config with some keys changed (null removes one), checked as a whole like a
 * full `slide` update: a patch can only produce a config `slide` could have set. Keys an
 * older version stored and this one no longer knows are dropped; kept, they would make every
 * later change to the slide fail.
 */
export function mergeSlidePatch(stored: string | null, patch: Record<string, unknown>): SlideConfig {
  let merged: Record<string, unknown> = {};
  try {
    const current = stored ? (JSON.parse(stored) as unknown) : null;
    if (current && typeof current === 'object' && !Array.isArray(current)) merged = knownFields(SlideDto, current);
  } catch {
    // A broken stored config: the patch has to make a whole one.
  }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  return instanceToPlain(validated(SlideDto, 'slidePatch', merged)) as SlideConfig;
}

function cleanSlide<T extends { transition?: { morphByItems?: Record<string, unknown> } }>(slide: T): T {
  const items = slide.transition?.morphByItems;
  if (!items) return slide;
  const clean: Record<string, MorphBy> = {};
  for (const [k, v] of Object.entries(items).slice(0, 500)) {
    if (k.length <= 64 && MORPH_BY_OPTIONS.includes(v as MorphBy)) clean[k] = v as MorphBy;
  }
  return {
    ...slide,
    transition: { ...slide.transition, morphByItems: Object.keys(clean).length ? clean : undefined },
  };
}
