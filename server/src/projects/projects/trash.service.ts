import { Injectable, Logger, NotFoundException, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, LessThan, Not, Repository } from 'typeorm';
import type { ProjectSummary, ProjectTrashResponse } from '@devdesigner/shared';
import { track } from '../../platform/analytics/track';
import { QuotaService } from '../../platform/quotas/quota.service';
import { RealtimePublisher } from '../../platform/realtime/realtime.publisher';
import { SyncLinkEntity } from '../../platform/sync/sync.entity';
import { Project } from './project.entity';
import { toProjectSummary } from './project.mapper';
import { ProjectsService } from './projects.service';

const DAY_MS = 24 * 60 * 60_000;
const SWEEP_MS = 6 * 60 * 60_000;

/**
 * Deleted projects. A project in the trash is gone for everybody (`deletedAt` is a TypeORM
 * delete-date column, so every ordinary query leaves it out: lists, access, share links, the
 * graph) until its owner takes it back, or until TRASH_DAYS are over and it is removed for good.
 */
@Injectable()
export class TrashService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TrashService.name);
  private readonly days: number;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    @InjectRepository(Project) private readonly projects: Repository<Project>,
    private readonly service: ProjectsService,
    private readonly quota: QuotaService,
    private readonly realtime: RealtimePublisher,
    config: ConfigService,
    @Optional() private readonly events?: EventEmitter2,
  ) {
    this.days = Number(config.get<number>('TRASH_DAYS', 30));
  }

  onModuleInit(): void {
    this.timer = setInterval(() => void this.sweep(), SWEEP_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Delete a project: into the trash. A desktop copy of a server's project is removed instead:
   * the server keeps the real one, and downloading it again needs these ids to be free.
   */
  async trash(projectId: string): Promise<void> {
    const mirror = await this.projects.manager.exists(SyncLinkEntity, { where: { projectId } });
    if (this.days <= 0 || mirror) return this.service.remove(projectId);
    const project = await this.projects.findOne({ where: { id: projectId }, select: { id: true, updatedAt: true } });
    if (!project) throw new NotFoundException(`Project ${projectId} not found.`);
    // `updatedAt` as it was: deleting is not an edit.
    await this.projects.update({ id: projectId }, { deletedAt: new Date(), updatedAt: project.updatedAt });
    // Collaborators still in the room lose access with it.
    this.realtime.accessRevoked(projectId);
    track(this.events, 'project.deleted', {}, { projectId });
  }

  async list(ownerId: string | null): Promise<ProjectTrashResponse> {
    if (!ownerId) return { days: this.days, projects: [] };
    const rows = await this.projects.find({
      where: { ownerId, deletedAt: Not(IsNull()) },
      withDeleted: true,
      order: { deletedAt: 'DESC' },
    });
    return { days: this.days, projects: rows.map(toProjectSummary) };
  }

  async restore(ownerId: string | null, projectId: string): Promise<ProjectSummary> {
    const project = await this.own(ownerId, projectId);
    await this.quota.assertCanCreateProjects(project.ownerId as string);
    await this.projects.update({ id: projectId }, { deletedAt: null, updatedAt: project.updatedAt });
    this.realtime.accessChanged(projectId);
    track(this.events, 'project.restored', { from: 'trash' }, { projectId });
    return toProjectSummary({ ...project, deletedAt: null });
  }

  /** Delete for good, before its time is up. */
  async purge(ownerId: string | null, projectId: string): Promise<void> {
    await this.own(ownerId, projectId);
    await this.service.remove(projectId);
  }

  async empty(ownerId: string | null): Promise<void> {
    for (const { id } of (await this.list(ownerId)).projects) await this.service.remove(id);
  }

  /** Remove what has been in the trash too long. */
  async sweep(now = Date.now()): Promise<number> {
    const cutoff = new Date(now - this.days * DAY_MS);
    const old = await this.projects.find({ where: { deletedAt: LessThan(cutoff) }, withDeleted: true, select: { id: true } });
    for (const { id } of old) {
      await this.service.remove(id).catch((err: unknown) => this.logger.warn({ err }, `Could not empty project ${id} from the trash`));
      // Yield between projects: the sweep must not hold the event loop.
      await new Promise((resolve) => setImmediate(resolve));
    }
    return old.length;
  }

  private async own(ownerId: string | null, projectId: string): Promise<Project> {
    const project = ownerId
      ? await this.projects.findOne({ where: { id: projectId, ownerId, deletedAt: Not(IsNull()) }, withDeleted: true })
      : null;
    if (!project) throw new NotFoundException('This project is not in your trash.');
    return project;
  }
}
