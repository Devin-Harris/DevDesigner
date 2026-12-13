import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Project } from '../projects/project.entity';
import { TableEntity } from './tables/table.entity';
import { ColumnEntity } from './columns/column.entity';
import { IndexEntity } from './indexes/index.entity';
import { RelationshipEntity } from './relationships/relationship.entity';
import { TablesService } from './tables/tables.service';
import { ColumnsService } from './columns/columns.service';
import { IndexesService } from './indexes/indexes.service';
import { RelationshipsService } from './relationships/relationships.service';
import type { AccessService } from '../../collaboration/access/access.service';
import type { RealtimePublisher } from '../../platform/realtime/realtime.publisher';
import type { QuotaService } from '../../platform/quotas/quota.service';

/**
 * Security round 2, AZ-4: child routes are authorized by an id -> project mapping that
 * is cached, so the services themselves must never reach a row outside the project
 * the guard resolved. AZ-12: an index only covers columns of its own table.
 */
describe('schema child services stay inside the resolved project', () => {
  let ds: DataSource;
  let tables: TablesService;
  let columns: ColumnsService;
  let indexes: IndexesService;
  let relationships: RelationshipsService;
  const emit = jest.fn();
  const ids = { a: '', b: '', tableB: '', colB: '', colB2: '', idxB: '', relB: '', tableA: '', colA: '', tableB2: '', colOther: '' };

  beforeAll(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [__dirname + '/../../**/*.entity{.ts,.js}'],
      synchronize: true,
    });
    await ds.initialize();
    const projects = ds.getRepository(Project);
    ids.a = (await projects.save({ name: 'attacker', ownerId: 'eve', type: 'ERD' } as Partial<Project>)).id;
    ids.b = (await projects.save({ name: 'victim', ownerId: 'bob', type: 'ERD' } as Partial<Project>)).id;
    const t = ds.getRepository(TableEntity);
    const c = ds.getRepository(ColumnEntity);
    ids.tableA = (await t.save({ projectId: ids.a, name: 'a', x: 0, y: 0 } as Partial<TableEntity>)).id;
    ids.tableB = (await t.save({ projectId: ids.b, name: 'users', x: 0, y: 0 } as Partial<TableEntity>)).id;
    ids.tableB2 = (await t.save({ projectId: ids.b, name: 'orders', x: 0, y: 0 } as Partial<TableEntity>)).id;
    const col = (tableId: string, name: string) =>
      c.save({ tableId, name, dataTypeName: 'INT', isPrimaryKey: false, isNullable: true, isUnique: false, isAutoIncrement: false, isUnsigned: false, orderIndex: 0 } as unknown as Partial<ColumnEntity>).then((r) => r.id);
    ids.colA = await col(ids.tableA, 'id');
    ids.colB = await col(ids.tableB, 'id');
    ids.colB2 = await col(ids.tableB, 'email');
    ids.colOther = await col(ids.tableB2, 'user_id');
    ids.idxB = (
      await ds.getRepository(IndexEntity).save({ tableId: ids.tableB, name: 'ix', columnIdsJson: JSON.stringify([ids.colB]), orderIndex: 0 } as unknown as Partial<IndexEntity>)
    ).id;
    ids.relB = (
      await ds.getRepository(RelationshipEntity).save({ projectId: ids.b, sourceColumnId: ids.colB, targetColumnId: ids.colOther, type: 'ONE_TO_MANY' } as Partial<RelationshipEntity>)
    ).id;

    const realtime = { emit } as unknown as RealtimePublisher;
    const access = { assertIdsInProject: jest.fn(), assertRefsInProject: jest.fn() } as unknown as AccessService;
    tables = new TablesService(t, projects, access, realtime, {} as QuotaService);
    columns = new ColumnsService(c, t, realtime);
    indexes = new IndexesService(ds.getRepository(IndexEntity), t, c, access, realtime);
    relationships = new RelationshipsService(ds.getRepository(RelationshipEntity), c, realtime);
  });

  afterAll(() => ds.destroy());
  beforeEach(() => emit.mockClear());

  it("404s project B's rows addressed through project A, and leaves them untouched", async () => {
    const nf = expect.any(NotFoundException);
    await expect(tables.update(ids.a, ids.tableB, { name: 'pwned' })).rejects.toEqual(nf);
    await expect(tables.updatePosition(ids.a, ids.tableB, { x: 9, y: 9 })).rejects.toEqual(nf);
    await expect(tables.remove(ids.a, ids.tableB)).rejects.toEqual(nf);
    await expect(columns.update(ids.a, ids.colB, { name: 'pwned' })).rejects.toEqual(nf);
    await expect(columns.remove(ids.a, ids.colB2)).rejects.toEqual(nf);
    await expect(columns.create(ids.a, ids.tableB, { name: 'x', dataType: 'INT' } as never)).rejects.toEqual(nf);
    await expect(indexes.update(ids.a, ids.idxB, { name: 'pwned' })).rejects.toEqual(nf);
    await expect(indexes.remove(ids.a, ids.idxB)).rejects.toEqual(nf);
    await expect(relationships.update(ids.a, ids.relB, { label: 'pwned' } as never)).rejects.toEqual(nf);
    await expect(relationships.remove(ids.a, ids.relB)).rejects.toEqual(nf);

    expect(emit).not.toHaveBeenCalled();
    expect((await ds.getRepository(TableEntity).findOneByOrFail({ id: ids.tableB })).name).toBe('users');
    expect(await ds.getRepository(ColumnEntity).countBy({ tableId: ids.tableB })).toBe(2);
    expect(await ds.getRepository(IndexEntity).countBy({ id: ids.idxB })).toBe(1);
    expect(await ds.getRepository(RelationshipEntity).countBy({ id: ids.relB })).toBe(1);
  });

  it('still edits rows inside the resolved project', async () => {
    await expect(columns.update(ids.b, ids.colB2, { name: 'mail' })).resolves.toMatchObject({ name: 'mail' });
    expect(emit).toHaveBeenCalledWith(ids.b, expect.objectContaining({ kind: 'column.updated' }));
  });

  it('refuses index columns from another table of the same project (AZ-12)', async () => {
    await expect(indexes.update(ids.b, ids.idxB, { columnIds: [ids.colB, ids.colOther] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      indexes.create(ids.b, ids.tableB, { name: 'ix2', columnIds: [ids.colOther] } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(indexes.update(ids.b, ids.idxB, { columnIds: [ids.colB2, ids.colB] })).resolves.toBeDefined();
  });
});
