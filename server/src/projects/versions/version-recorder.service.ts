import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PROJECT_MUTATION_EVENT, PROJECT_MUTATIONS_EVENT } from '@devdesigner/shared';
import { PROJECT_READ_EVENT, type ProjectReadEvent } from '../../platform/graph-cache/graph-cache';
import { VersionsService } from './versions.service';

/** Work stopped for this long: record where it got to. */
export const IDLE_MS = 2 * 60_000;
/** Non-stop work is recorded at least this often. */
export const LONGEST_MS = 10 * 60_000;
const TICK_MS = 20_000;
/** Opening a project again within this time does not look again. */
const OPEN_CHECK_MS = 10 * 60_000;
const MAX_TRACKED = 5_000;

/**
 * Decides when a version is taken: when a project is opened with changes no version shows yet
 * (so the state before today's work is always there), when work on it pauses, and every ten
 * minutes while it goes on. One at a time and off the request path, so nobody waits for it.
 */
@Injectable()
export class VersionRecorder implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(VersionRecorder.name);
  private readonly changed = new Map<string, { since: number; last: number }>();
  private readonly opened = new Map<string, number>();
  private queue: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly versions: VersionsService) {}

  onModuleInit(): void {
    if (this.versions.days <= 0) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    // Unrecorded work is picked up when the project is next opened.
    if (this.timer) clearInterval(this.timer);
  }

  @OnEvent(PROJECT_MUTATION_EVENT)
  @OnEvent(PROJECT_MUTATIONS_EVENT)
  onChange({ projectId }: { projectId: string }, now = Date.now()): void {
    if (this.versions.days <= 0) return;
    const entry = this.changed.get(projectId);
    if (entry) entry.last = now;
    else this.changed.set(projectId, { since: now, last: now });
  }

  @OnEvent(PROJECT_READ_EVENT)
  onRead({ projectId, accessLevel }: ProjectReadEvent, now = Date.now()): void {
    if (this.versions.days <= 0 || accessLevel === 'VIEW' || this.changed.has(projectId)) return;
    if (now - (this.opened.get(projectId) ?? -Infinity) < OPEN_CHECK_MS) return;
    if (this.opened.size >= MAX_TRACKED) this.opened.clear();
    this.opened.set(projectId, now);
    void this.enqueue(projectId, true);
  }

  tick(now = Date.now()): void {
    for (const [projectId, { since, last }] of this.changed) {
      if (now - last < IDLE_MS && now - since < LONGEST_MS) continue;
      this.changed.delete(projectId);
      void this.enqueue(projectId, false);
    }
  }

  /** Resolves when everything queued so far is recorded (tests). */
  settled(): Promise<void> {
    return this.queue;
  }

  private enqueue(projectId: string, onlyIfNew: boolean): Promise<void> {
    this.queue = this.queue.then(async () => {
      // Let requests that are waiting go first.
      await new Promise((resolve) => setImmediate(resolve));
      try {
        if (onlyIfNew && (await this.versions.isCurrent(projectId))) return;
        await this.versions.record(projectId, 'auto');
      } catch (err) {
        // Usually a project deleted meanwhile; never worth more than a line.
        this.logger.warn(`Could not record a version of project ${projectId}: ${(err as Error).message}`);
      }
    });
    return this.queue;
  }
}
