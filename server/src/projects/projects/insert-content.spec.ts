// POST /projects/:id/insert-content (perf round 2, RP2.2): deleted rows come back under their
// own ids, place and stacking, in one transaction.

import { BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { SchemaModel } from '@devdesigner/shared';
import { Project } from './project.entity';
import { assertRestorableIds, projectColumnIds } from './projects.service';
import { writeSchemaInto } from '../project-file/project-import.writer';
import { TableEntity } from '../schema/tables/table.entity';
import { ColumnEntity } from '../schema/columns/column.entity';
import { RelationshipEntity } from '../schema/relationships/relationship.entity';
import { ElementEntity } from '../canvas/elements/element.entity';

const T = '11111111-1111-4111-8111-111111111111';
const C1 = '22222222-2222-4222-8222-222222222222';
const C2 = '33333333-3333-4333-8333-333333333333';
const R = '44444444-4444-4444-8444-444444444444';
const E = '55555555-5555-4555-8555-555555555555';
const FRAME = '66666666-6666-4666-8666-666666666666';

function content(): SchemaModel {
  const col = (id: string, name: string, pk = false) => ({
    id,
    name,
    dataType: { name: 'INT' },
    isPrimaryKey: pk,
    isNullable: !pk,
    isUnique: false,
    isAutoIncrement: false,
    order: pk ? 0 : 1,
  });
  return {
    tables: [{ id: T, name: 'users', x: 300, y: 200, columns: [col(C1, 'id', true), col(C2, 'parent_id')], indexes: [] }],
    relationships: [{ id: R, sourceColumnId: C1, targetColumnId: C2, type: 'ONE_TO_MANY' }],
    elements: [
      {
        id: E,
        type: 'rectangle',
        x: 40,
        y: 50,
        width: 100,
        height: 60,
        angle: 0,
        zIndex: 5,
        strokeColor: '#000000',
        backgroundColor: 'transparent',
        fillStyle: 'none',
        strokeWidth: 2,
        strokeStyle: 'solid',
        opacity: 100,
        slideId: FRAME,
      },
    ],
    sequenceDiagrams: [],
    lifelines: [],
    sequenceMessages: [],
    notes: [],
  } as unknown as SchemaModel;
}

describe('restoring deleted rows under their own ids', () => {
  let ds: DataSource;
  let projectId: string;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [__dirname + '/../../**/*.entity.ts'],
      synchronize: true,
    });
    await ds.initialize();
    projectId = (await ds.getRepository(Project).save({ name: 'P' })).id;
    await ds.getRepository(ElementEntity).save({
      id: FRAME,
      projectId,
      type: 'frame',
      x: 0,
      y: 0,
      width: 1280,
      height: 720,
      angle: 0,
      zIndex: 9,
      strokeColor: '#000000',
      backgroundColor: 'transparent',
      fillStyle: 'none',
      strokeWidth: 1,
      strokeStyle: 'solid',
      opacity: 100,
    } as Partial<ElementEntity>);
  });
  afterEach(() => ds.destroy());

  const restore = (schema: SchemaModel) =>
    ds.transaction((m) =>
      writeSchemaInto(m, projectId, schema, {
        keepIds: true,
        linkExisting: { elementIds: new Set([FRAME]), tableIds: new Set() },
      }),
    );

  it('keeps ids, position, stacking and links to what is still there', async () => {
    await restore(content());
    const table = await ds.getRepository(TableEntity).findOneByOrFail({ id: T });
    expect([table.x, table.y]).toEqual([300, 200]);
    expect((await ds.getRepository(ColumnEntity).findBy({ tableId: T })).map((c) => c.id).sort()).toEqual([C1, C2]);
    expect(await ds.getRepository(RelationshipEntity).findOneBy({ id: R })).toMatchObject({ sourceColumnId: C1, targetColumnId: C2 });
    expect(await ds.getRepository(ElementEntity).findOneBy({ id: E })).toMatchObject({ x: 40, y: 50, zIndex: 5, slideId: FRAME });
  });

  it('writes nothing when an id is already taken', async () => {
    await restore(content());
    const again = content();
    again.elements = [];
    again.tables[0].id = '77777777-7777-4777-8777-777777777777';
    // The columns still carry taken ids: the whole restore fails.
    await expect(restore(again)).rejects.toThrow(/UNIQUE constraint failed|PRIMARY/i);
    expect(await ds.getRepository(TableEntity).count()).toBe(1);
  });

  it("re-links a restored table's foreign keys to other tables' columns", async () => {
    // users (T, C1, C2) is there; restore orders with a key into users.id.
    const users = content();
    users.relationships = [];
    users.elements = [];
    await restore(users);
    const O = '88888888-8888-4888-8888-888888888888';
    const OC = '99999999-9999-4999-8999-999999999999';
    const REL = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const orders = content();
    orders.elements = [];
    orders.tables = [{ ...orders.tables[0], id: O, name: 'orders', columns: [{ ...orders.tables[0].columns[1], id: OC, name: 'user_id' }] }];
    orders.relationships = [{ ...orders.relationships[0], id: REL, sourceColumnId: C1, targetColumnId: OC }];
    const columns = await projectColumnIds(ds.manager, projectId);
    expect([...columns].sort()).toEqual([C1, C2]);
    await ds.transaction((m) =>
      writeSchemaInto(m, projectId, orders, {
        keepIds: true,
        linkExisting: { elementIds: new Set(), tableIds: new Set([T]), columnIds: columns },
      }),
    );
    expect(await ds.getRepository(RelationshipEntity).findOneBy({ id: REL })).toMatchObject({ sourceColumnId: C1, targetColumnId: OC });
  });

  it('only takes UUIDs, each once', () => {
    expect(() => assertRestorableIds(content())).not.toThrow();
    const bad = content();
    bad.elements[0].id = 'not-a-uuid';
    expect(() => assertRestorableIds(bad)).toThrow(BadRequestException);
    const twice = content();
    twice.relationships[0].id = E;
    expect(() => assertRestorableIds(twice)).toThrow(/appears twice/);
  });
});
