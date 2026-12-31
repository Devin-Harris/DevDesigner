import 'reflect-metadata';
import type { DataSource } from 'typeorm';
import type { Client } from 'pg';
import { openDatabase } from '../../platform/database/copy-database';
import { startPostgres } from '../../platform/database/testing/postgres-server';
import type { RealtimePublisher } from '../../platform/realtime/realtime.publisher';
import { GraphLoaderService } from '../common/graph-loader.service';
import { ElementEntity } from '../canvas/elements/element.entity';
import { LifelineEntity } from '../canvas/sequence/lifeline.entity';
import { SequenceDiagramEntity } from '../canvas/sequence/sequence-diagram.entity';
import { SequenceMessageEntity } from '../canvas/sequence/sequence-message.entity';
import { RelationshipEntity } from '../schema/relationships/relationship.entity';
import { TableEntity } from '../schema/tables/table.entity';
import { OutsideEdits } from './outside-edits.service';
import { Project } from './project.entity';

describe('edits made directly in the PostgreSQL database', () => {
  let server: Awaited<ReturnType<typeof startPostgres>>;
  let db: DataSource;
  let edits: OutsideEdits;
  const realtime = { emit: jest.fn(), accessChanged: jest.fn(), accessRevoked: jest.fn() };

  beforeAll(async () => {
    server = await startPostgres();
    db = await openDatabase(`postgres://postgres@127.0.0.1:${server.port}/postgres`, { write: true });
    const graphs = new GraphLoaderService(
      db.getRepository(Project),
      db.getRepository(TableEntity),
      db.getRepository(RelationshipEntity),
      db.getRepository(ElementEntity),
      db.getRepository(SequenceDiagramEntity),
      db.getRepository(LifelineEntity),
      db.getRepository(SequenceMessageEntity),
    );
    edits = new OutsideEdits(db, graphs, realtime as unknown as RealtimePublisher);
    await edits.onApplicationBootstrap();
  }, 60_000);

  afterAll(async () => {
    await edits.onModuleDestroy();
    await db.destroy();
    await server.stop();
  });

  /** The test server has one session for everybody, so its news arrives where the edit is made. */
  const outside = async (sql: string): Promise<void> => {
    const client = (edits as unknown as { client: Client }).client;
    await client.query("SET application_name = 'HeidiSQL'");
    await client.query(sql);
    await client.query("SET application_name = 'devdesigner'");
    await new Promise((resolve) => setTimeout(resolve, 600));
  };

  it('are shown to everyone in the project, once per burst', async () => {
    const project = await db.getRepository(Project).save({ name: 'p', ownerId: 'u' });
    const tables = await db.getRepository(TableEntity).save([
      { projectId: project.id, name: 'a' },
      { projectId: project.id, name: 'b' },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(realtime.emit).not.toHaveBeenCalled();

    await outside(`UPDATE tables SET name = name || '_new' WHERE "projectId" = '${project.id}'`);
    expect(realtime.emit).toHaveBeenCalledTimes(1);
    const [id, mutation, origin] = realtime.emit.mock.calls[0];
    expect([id, mutation.kind, origin]).toEqual([project.id, 'project.replaced', null]);
    expect(mutation.schema.tables.map((t: { name: string }) => t.name)).toEqual(['a_new', 'b_new']);
    expect(tables).toHaveLength(2);

    await outside(`DELETE FROM projects WHERE id = '${project.id}'`);
    expect(realtime.accessRevoked).toHaveBeenCalledWith(project.id);
    expect(realtime.emit).toHaveBeenCalledTimes(1);
  });
});
