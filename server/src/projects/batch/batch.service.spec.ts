import 'reflect-metadata';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { DataSource, In } from 'typeorm';
import { applyModelPatch, type RealtimeMutation } from '@devdesigner/shared';
import type { AccessService } from '../../collaboration/access/access.service';
import type { RealtimePublisher } from '../../platform/realtime/realtime.publisher';
import { Project } from '../projects/project.entity';
import { TableEntity } from '../schema/tables/table.entity';
import { ColumnEntity } from '../schema/columns/column.entity';
import { IndexEntity } from '../schema/indexes/index.entity';
import { RelationshipEntity } from '../schema/relationships/relationship.entity';
import { ElementEntity } from '../canvas/elements/element.entity';
import { configureEmbedOrigins } from '../canvas/elements/elements.service';
import { toElementModel } from '../canvas/elements/element.mapper';
import { clientId } from '../common/client-id';
import { BatchService } from './batch.service';
import { batchResult } from './batch-ack';
import { setRevisionStore } from '../../platform/http/project-revision';
import { openRevisionStore } from '../../platform/graph-cache/revision-store';
import type { RevisionStore } from '../../platform/http/project-revision';
import { openTestDatabase } from '../../platform/database/testing/open-test-database';

describe('BatchService', () => {
  let ds: DataSource;
  let emitted: RealtimeMutation[][];
  const ids: Record<string, string> = {};

  const service = (patches: boolean): BatchService =>
    new BatchService(
      ds,
      { assertRefsInProject: jest.fn().mockResolvedValue(undefined) } as unknown as AccessService,
      { emitMany: (_p: string, m: RealtimeMutation[]) => emitted.push(m) } as unknown as RealtimePublisher,
      { get: (k: string, d: unknown) => (k === 'REALTIME_PATCH_MUTATIONS' ? String(patches) : d) } as unknown as ConfigService,
    );

  beforeEach(async () => {
    emitted = [];
    ds = await openTestDatabase();
    for (const name of ['A', 'B']) {
      const p = await ds.getRepository(Project).save({ name, ownerId: `owner-${name}`, type: 'ERD' } as Partial<Project>);
      const t = await ds.getRepository(TableEntity).save({ projectId: p.id, name: 'users', x: 0, y: 0 } as Partial<TableEntity>);
      const c1 = await ds.getRepository(ColumnEntity).save({ tableId: t.id, name: 'id', dataTypeName: 'INT', orderIndex: 0 } as Partial<ColumnEntity>);
      const c2 = await ds.getRepository(ColumnEntity).save({ tableId: t.id, name: 'ref', dataTypeName: 'INT', orderIndex: 1 } as Partial<ColumnEntity>);
      const ix = await ds
        .getRepository(IndexEntity)
        .save({ tableId: t.id, name: 'ix', columnIdsJson: JSON.stringify([c1.id]), orderIndex: 0 } as Partial<IndexEntity>);
      const r = await ds.getRepository(RelationshipEntity).save({
        projectId: p.id,
        sourceColumnId: c1.id,
        targetColumnId: c2.id,
        type: 'ONE_TO_MANY',
      } as Partial<RelationshipEntity>);
      const e = await ds.getRepository(ElementEntity).save({
        projectId: p.id,
        type: 'text',
        x: 0,
        y: 0,
        width: 10,
        height: 10,
        angle: 0,
        strokeColor: '#000000',
        fillStyle: 'none',
        strokeWidth: 1,
        strokeStyle: 'solid',
        opacity: 100,
        zIndex: 0,
        text: 'a long text that must not travel with a move',
      } as Partial<ElementEntity>);
      Object.assign(ids, { [`p${name}`]: p.id, [`t${name}`]: t.id, [`c${name}`]: c1.id, [`c2${name}`]: c2.id, [`ix${name}`]: ix.id, [`r${name}`]: r.id, [`e${name}`]: e.id });
    }
  });

  afterEach(async () => {
    await ds.destroy();
  });

  it('broadcasts full models with REALTIME_PATCH_MUTATIONS off', async () => {
    const { mutations } = await service(false).apply(ids.pA, { elements: [{ id: ids.eA, x: 5 }] });
    expect(mutations).toEqual([{ kind: 'element.updated', element: expect.objectContaining({ id: ids.eA, x: 5, text: expect.any(String) }) }]);
    expect((await ds.getRepository(ElementEntity).findOneByOrFail({ id: ids.eA })).x).toBe(5);
  });

  it('broadcasts only the changed fields with patch mutations on, and nothing for no-op patches', async () => {
    const before = toElementModel(await ds.getRepository(ElementEntity).findOneByOrFail({ id: ids.eA }));
    const { mutations } = await service(true).apply(ids.pA, {
      elements: [{ id: ids.eA, x: 7, y: 0 }],
      tables: [{ id: ids.tA, x: 0 }],
    });
    expect(mutations).toEqual([{ kind: 'element.patched', elementId: ids.eA, patch: { x: 7 } }]);
    expect(emitted).toEqual([mutations]);
    const after = toElementModel(await ds.getRepository(ElementEntity).findOneByOrFail({ id: ids.eA }));
    const m = mutations[0] as unknown as Extract<RealtimeMutation, { kind: 'element.patched' }>;
    expect(applyModelPatch(before, m)).toEqual(after);
  });

  describe('write path (perf round 2, PS-7)', () => {
    it('still rejects a move whose value is not a number (no fast path for it)', async () => {
      await expect(service(true).apply(ids.pA, { elements: [{ id: ids.eA, x: '5' }] })).rejects.toBeInstanceOf(BadRequestException);
      await expect(service(true).apply(ids.pA, { elements: [{ id: ids.eA, x: 1, bogus: 2 }] })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('writes grouped rows with the right values and types', async () => {
      const e2 = await ds.getRepository(ElementEntity).save({
        ...(await ds.getRepository(ElementEntity).findOneByOrFail({ id: ids.eA })),
        id: undefined,
      } as unknown as Partial<ElementEntity>);
      await service(true).apply(ids.pA, {
        elements: [
          { id: ids.eA, x: 11, y: 12 },
          { id: e2.id, x: 21, y: 22 },
        ],
        columns: [{ id: ids.cA, isNullable: false, name: 'renamed' }],
      });
      const rows = await ds.getRepository(ElementEntity).findBy({ id: In([ids.eA, e2.id]) });
      expect(rows.map((r) => [r.x, r.y]).sort()).toEqual([[11, 12], [21, 22]]);
      const column = await ds.getRepository(ColumnEntity).findOneByOrFail({ id: ids.cA });
      expect(column.isNullable).toBe(false);
      expect(column.name).toBe('renamed');
    });
  });

  it('bumps the revision inside the write transaction and hands it to the broadcast (perf round 2, PS-2)', async () => {
    const inner = (await openRevisionStore(ds)) as RevisionStore;
    const order: string[] = [];
    const transaction = ds.transaction.bind(ds) as (run: (m: unknown) => Promise<unknown>) => Promise<unknown>;
    jest.spyOn(ds, 'transaction').mockImplementation((async (run: (m: unknown) => Promise<unknown>) => {
      const result = await transaction(run);
      order.push('commit');
      return result;
    }) as never);
    setRevisionStore({ read: inner.read, bump: (id) => (order.push('bump'), inner.bump(id)) });
    const handed: Array<number | undefined> = [];
    const svc = new BatchService(
      ds,
      { assertRefsInProject: jest.fn().mockResolvedValue(undefined) } as unknown as AccessService,
      { emitMany: (_p: string, _m: RealtimeMutation[], _o: unknown, rev?: number) => handed.push(rev) } as unknown as RealtimePublisher,
      { get: (_k: string, d: unknown) => d } as unknown as ConfigService,
    );
    try {
      const before = inner.read(ids.pA)!;
      await svc.apply(ids.pA, { elements: [{ id: ids.eA, x: 9 }] });
      expect(order).toEqual(['bump', 'commit']);
      expect(inner.read(ids.pA)).toBe(before + 1);
      expect(handed).toEqual([before + 1]);
    } finally {
      setRevisionStore(null);
    }
  });

  it("applies the live-frame URL rules to batch patches (security round 2, CL-4)", async () => {
    const embed = await ds.getRepository(ElementEntity).save({
      ...(await ds.getRepository(ElementEntity).findOneByOrFail({ id: ids.eA })),
      id: undefined,
      type: 'embed',
      text: 'https://example.com',
    } as unknown as ElementEntity);
    configureEmbedOrigins(['http://localhost:4242']);
    try {
      for (const text of ['javascript:alert(1)', 'http://localhost:4242/projects/x']) {
        await expect(service(false).apply(ids.pA, { elements: [{ id: embed.id, text }] })).rejects.toThrow(
          BadRequestException,
        );
      }
      await service(false).apply(ids.pA, { elements: [{ id: embed.id, text: 'https://other.example' }] });
      expect((await ds.getRepository(ElementEntity).findOneByOrFail({ id: embed.id })).text).toBe('https://other.example');
    } finally {
      configureEmbedOrigins([]);
    }
  });

  it('patches columns and indexes as batch sections', async () => {
    const full = await service(false).apply(ids.pA, {
      columns: [{ id: ids.cA, name: 'pk', dataType: { name: 'BIGINT' } }],
      indexes: [{ id: ids.ixA, isUnique: true }],
    });
    expect(full.mutations.map((x) => x.kind)).toEqual(['column.updated', 'index.updated']);
    const patched = await service(true).apply(ids.pA, { columns: [{ id: ids.cA, isNullable: false }] });
    expect(patched.mutations).toEqual([
      { kind: 'column.patched', tableId: ids.tA, columnId: ids.cA, patch: { isNullable: false } },
    ]);
    const col = await ds.getRepository(ColumnEntity).findOneByOrFail({ id: ids.cA });
    expect([col.name, col.dataTypeName, col.isNullable]).toEqual(['pk', 'BIGINT', false]);
  });

  it('refuses columns, indexes and deletes from another project (404)', async () => {
    await expect(service(false).apply(ids.pA, { columns: [{ id: ids.cB, name: 'x' }] })).rejects.toBeInstanceOf(NotFoundException);
    await expect(service(false).apply(ids.pA, { indexes: [{ id: ids.ixB, name: 'x' }] })).rejects.toBeInstanceOf(NotFoundException);
    await expect(service(false).apply(ids.pA, { deletes: { columns: [ids.cB] } })).rejects.toBeInstanceOf(NotFoundException);
    expect(await ds.getRepository(ColumnEntity).existsBy({ id: ids.cB })).toBe(true);
  });

  it('deletes columns and indexes with their table id, cascading relationships', async () => {
    const { mutations } = await service(false).apply(ids.pA, { deletes: { columns: [ids.c2A], indexes: [ids.ixA] } });
    expect(mutations).toEqual([
      { kind: 'index.deleted', tableId: ids.tA, indexId: ids.ixA },
      { kind: 'column.deleted', tableId: ids.tA, columnId: ids.c2A },
    ]);
    expect(await ds.getRepository(RelationshipEntity).existsBy({ id: ids.rA })).toBe(false);
  });

  it('acks patch mutations with their row ids (?return=none)', async () => {
    const result = await service(true).apply(ids.pA, { elements: [{ id: ids.eA, x: 9 }] });
    expect(batchResult(ids.pA, result, true)).toEqual(expect.objectContaining({ ok: true, ids: [ids.eA] }));
  });
});

describe('clientId (optimistic creates)', () => {
  it('accepts a fresh id and refuses (409) one already in use', async () => {
    const ds = await openTestDatabase();
    const repo = ds.getRepository(Project);
    const taken = (await repo.save({ name: 'p', ownerId: 'o', type: 'ERD' } as Partial<Project>)).id;
    await expect(clientId(repo, undefined, 'Project')).resolves.toEqual({});
    await expect(clientId(repo, '6f1c2b6e-0d7a-4c55-9a43-5f0a7a0b9e11', 'Project')).resolves.toEqual({
      id: '6f1c2b6e-0d7a-4c55-9a43-5f0a7a0b9e11',
    });
    await expect(clientId(repo, taken, 'Project')).rejects.toBeInstanceOf(ConflictException);
    await ds.destroy();
  });
});
