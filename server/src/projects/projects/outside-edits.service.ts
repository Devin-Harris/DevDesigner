import { Injectable, Logger, NotFoundException, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Client } from 'pg';
import type { DataSource } from 'typeorm';
import { isPostgres } from '../../platform/database/create-data-source';
import type { PostgresOptions } from '../../platform/database/postgres';
import { RealtimePublisher } from '../../platform/realtime/realtime.publisher';
import { GraphLoaderService } from '../common/graph-loader.service';

const CHANNEL = 'devdesigner_outside_edit';
/** A grid edit in a database viewer is often many statements: they are shown together. */
const GATHER_MS = 300;
const RECONNECT_MS = 5_000;

/**
 * Shows edits made directly in the PostgreSQL database (HeidiSQL, psql) to everyone who has the
 * project open. The triggers of the NoticeOutsideEdits migration announce them.
 */
@Injectable()
export class OutsideEdits implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OutsideEdits.name);
  private readonly changed = new Set<string>();
  private client: Client | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly graphs: GraphLoaderService,
    private readonly realtime: RealtimePublisher,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (isPostgres(this.dataSource)) await this.listen();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.client?.end().catch(() => undefined);
  }

  /** A connection of its own: one from the pool goes back to it, and stops hearing. */
  private async listen(): Promise<void> {
    if (this.stopped) return;
    const options = this.dataSource.options as PostgresOptions;
    const { Client: PgClient } = options.driver as typeof import('pg');
    const client = new PgClient({
      connectionString: options.url,
      ssl: options.ssl as boolean,
      application_name: options.applicationName,
      keepAlive: true,
    });
    let lost = false;
    const again = (err?: Error): void => {
      if (lost || this.stopped) return;
      lost = true;
      this.logger.warn(`Not hearing about direct database edits, trying again: ${err?.message ?? 'connection closed'}`);
      void client.end().catch(() => undefined);
      setTimeout(() => void this.listen(), RECONNECT_MS).unref();
    };
    client.on('error', again);
    client.on('end', () => again());
    client.on('notification', (message) => {
      if (message.channel === CHANNEL && message.payload) this.note(message.payload);
    });
    try {
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
      this.client = client;
    } catch (err) {
      again(err as Error);
    }
  }

  private note(projectId: string): void {
    this.changed.add(projectId);
    this.timer ??= setTimeout(() => {
      this.timer = null;
      void this.show();
    }, GATHER_MS);
  }

  private async show(): Promise<void> {
    const projects = [...this.changed];
    this.changed.clear();
    for (const projectId of projects) {
      try {
        this.realtime.accessChanged(projectId);
        const { schema } = await this.graphs.graph(projectId, 'OWNER');
        this.realtime.emit(projectId, { kind: 'project.replaced', schema }, null);
      } catch (err) {
        if (err instanceof NotFoundException) this.realtime.accessRevoked(projectId);
        else this.logger.warn(`Could not show a direct database edit: ${(err as Error).message}`);
      }
    }
  }
}
