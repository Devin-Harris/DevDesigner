import { clientId } from '../../common/client-id';
import { PROJECT_FILE_LIMITS } from '@devdesigner/shared';
import { assertRowCap } from '../../common/row-caps';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import type { IndexModel } from '@devdesigner/shared';
import { TableEntity } from '../tables/table.entity';
import { ColumnEntity } from '../columns/column.entity';
import { AccessService } from '../../../collaboration/access/access.service';
import { applyDefined } from '../../common/apply-patch';
import { RealtimePublisher } from '../../../platform/realtime/realtime.publisher';
import { IndexEntity } from './index.entity';
import { toIndexModel } from './index.mapper';
import { CreateIndexDto } from './dto/create-index.dto';
import { UpdateIndexDto } from './dto/update-index.dto';
import { ReorderIndexesDto } from './dto/reorder-indexes.dto';

/**
 * Business logic for table indexes. New indexes append to the end of their
 * table; reorder persists the new order in one small call. Deleting the parent
 * table cascades to its indexes (FK). Every mutation broadcasts the persisted
 * change to the project's realtime room.
 */
@Injectable()
export class IndexesService {
  constructor(
    @InjectRepository(IndexEntity)
    private readonly indexes: Repository<IndexEntity>,
    @InjectRepository(TableEntity)
    private readonly tables: Repository<TableEntity>,
    @InjectRepository(ColumnEntity)
    private readonly columns: Repository<ColumnEntity>,
    private readonly access: AccessService,
    private readonly realtime: RealtimePublisher,
  ) {}

  async create(
    projectId: string,
    tableId: string,
    dto: CreateIndexDto,
  ): Promise<IndexModel> {
    await this.access.assertIdsInProject('column', dto.columnIds, projectId);
    const table = await this.tables.findOne({ where: { id: tableId, projectId } });
    if (!table) {
      throw new NotFoundException(`Table ${tableId} not found.`);
    }
    await this.assertColumnsInTable(dto.columnIds, tableId);
    const count = await this.indexes.count({ where: { tableId } });
    await assertRowCap(count, PROJECT_FILE_LIMITS.indexesPerTable, 'indexes per table');
    const entity = this.indexes.create({
      ...(await clientId(this.indexes, dto.id, 'Index')),
      tableId,
      name: dto.name,
      columnIdsJson: JSON.stringify(dto.columnIds),
      isUnique: dto.isUnique ?? false,
      orderIndex: count,
    });
    const saved = await this.indexes.save(entity);
    const model = toIndexModel(saved);
    this.realtime.emit(projectId, { kind: 'index.created', tableId, index: model });
    return model;
  }

  async update(
    projectId: string,
    indexId: string,
    dto: UpdateIndexDto,
  ): Promise<IndexModel> {
    await this.access.assertIdsInProject('column', dto.columnIds ?? [], projectId);
    const index = await this.findOrThrow(projectId, indexId);
    if (dto.columnIds) await this.assertColumnsInTable(dto.columnIds, index.tableId);
    applyIndexPatch(index, dto);
    const saved = await this.indexes.save(index);
    const model = toIndexModel(saved);
    this.realtime.emit(projectId, {
      kind: 'index.updated',
      tableId: index.tableId,
      index: model,
    });
    return model;
  }

  async reorder(
    projectId: string,
    tableId: string,
    dto: ReorderIndexesDto,
  ): Promise<void> {
    const indexes = await this.indexes.find({ where: { tableId } });
    const byId = new Map(indexes.map((i) => [i.id, i]));
    const updates: IndexEntity[] = [];
    dto.orderedIndexIds.forEach((id, order) => {
      const index = byId.get(id);
      if (index && index.orderIndex !== order) {
        index.orderIndex = order;
        updates.push(index);
      }
    });
    if (updates.length) {
      await this.indexes.save(updates);
    }
    this.realtime.emit(projectId, {
      kind: 'index.reordered',
      tableId,
      orderedIndexIds: dto.orderedIndexIds,
    });
  }

  async remove(
    projectId: string,
    indexId: string,
  ): Promise<void> {
    const index = await this.findOrThrow(projectId, indexId);
    const tableId = index.tableId;
    const result = await this.indexes.delete({ id: indexId, tableId });
    if (!result.affected) {
      throw new NotFoundException(`Index ${indexId} not found.`);
    }
    this.realtime.emit(projectId, { kind: 'index.deleted', tableId, indexId });
  }

  /**
   * An index covers columns of its own table, not just any column in the project
   * (security round 2, AZ-12).
   */
  private async assertColumnsInTable(columnIds: readonly string[], tableId: string): Promise<void> {
    if (!columnIds.length) return;
    const found = await this.columns.count({ where: { id: In([...new Set(columnIds)]), tableId } });
    if (found !== new Set(columnIds).size) {
      throw new BadRequestException('An index can only use columns of its own table.');
    }
  }

  /** Scoped to the guard-resolved project through its table (security round 2, AZ-4). */
  private async findOrThrow(projectId: string, indexId: string): Promise<IndexEntity> {
    const index = await this.indexes.findOne({ where: { id: indexId, table: { projectId } } });
    if (!index) {
      throw new NotFoundException(`Index ${indexId} not found.`);
    }
    return index;
  }
}

/** Apply a validated index patch in place (shared with the batch endpoint). */
export function applyIndexPatch(index: IndexEntity, dto: UpdateIndexDto): void {
  applyDefined(index, dto, ['name', 'isUnique']);
  if (dto.columnIds !== undefined) {
    index.columnIdsJson = JSON.stringify(dto.columnIds);
  }
}
