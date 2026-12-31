import 'reflect-metadata';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DataSource } from 'typeorm';
import type { FillStyle, StrokeStyle } from '@devdesigner/shared';
import { ProjectImageEntity } from '../../projects/canvas/images/project-image.entity';
import { ElementEntity } from '../../projects/canvas/elements/element.entity';
import { Project } from '../../projects/projects/project.entity';
import { ColumnEntity } from '../../projects/schema/columns/column.entity';
import { TableEntity } from '../../projects/schema/tables/table.entity';
import { copyDatabase, fillFromSqlite, openDatabase } from './copy-database';
import { toPostgres } from './postgres';
import { startPostgres } from './testing/postgres-server';

const STYLE = { strokeColor: '#000000', fillStyle: 'solid' as FillStyle, strokeStyle: 'solid' as StrokeStyle };
const dir = mkdtempSync(join(tmpdir(), 'dd-copy-'));
let server: Awaited<ReturnType<typeof startPostgres>>;
let url: string;

beforeAll(async () => {
  server = await startPostgres();
  url = `postgres://postgres@127.0.0.1:${server.port}/postgres`;
}, 60_000);

afterAll(async () => {
  await server.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** The database the app would find on its first start, tables and all. */
async function freshPostgres(): Promise<DataSource> {
  const db = await openDatabase(url, { write: false });
  await db.query('DROP SCHEMA public CASCADE');
  await db.query('CREATE SCHEMA public');
  await db.runMigrations();
  return db;
}

describe('SQL written for SQLite', () => {
  it('is put into PostgreSQL words', () => {
    expect(toPostgres(`SELECT p.ownerId, COUNT(*) AS n FROM projects p WHERE p.id = ? AND name LIKE ? ESCAPE '\\'`)).toBe(
      `SELECT p."ownerId", COUNT(*) AS n FROM projects p WHERE p.id = $1 AND name ILIKE $2 ESCAPE '\\'`,
    );
    expect(toPostgres(`UPDATE "elements" SET "zIndex" = ? WHERE k = 'is it aB?' AND "id" = ?`)).toBe(
      `UPDATE "elements" SET "zIndex" = $1 WHERE k = 'is it aB?' AND "id" = $2`,
    );
  });
});

describe('PostgreSQL', () => {
  let db: DataSource;
  beforeEach(async () => {
    db = await freshPostgres();
  });
  afterEach(async () => {
    await db.destroy();
  });

  // If this fails, an entity changed without a migration: scripts/generate-migration.ts writes both.
  it('gets exactly the entity schema from its migrations', async () => {
    const pending = await db.driver.createSchemaBuilder().log();
    expect(pending.upQueries.map((q) => q.query)).toEqual([]);
  });

  it('notices edits made with another program, and only those', async () => {
    const project = await db.getRepository(Project).save({ name: 'p', ownerId: 'u' });
    const table = await db.getRepository(TableEntity).save({ projectId: project.id, name: 'users' });
    const column = await db.getRepository(ColumnEntity).save({ tableId: table.id, name: 'id', dataTypeName: 'INT' });
    const revision = async () => (await db.getRepository(Project).findOneByOrFail({ id: project.id })).revision;

    await db.query("SET application_name = 'devdesigner'");
    await db.query('UPDATE columns SET name = ? WHERE id = ?', ['key', column.id]);
    const before = await revision();
    await db.query("SET application_name = 'HeidiSQL'");
    await db.query('UPDATE columns SET name = ? WHERE id = ?', ['uid', column.id]);
    expect(await revision()).toBe(before + 1);
    await db.query('UPDATE projects SET name = ? WHERE id = ?', ['renamed', project.id]);
    expect(await revision()).toBe(before + 2);
    // The column goes with it: one edit, not two.
    await db.query('DELETE FROM tables WHERE id = ?', [table.id]);
    expect(await revision()).toBe(before + 3);
    await db.query('DELETE FROM projects WHERE id = ?', [project.id]);
    expect(await db.getRepository(Project).count()).toBe(0);
  });

  it('refuses nothing SQLite accepts: long texts, positions between two others', async () => {
    const project = await db.getRepository(Project).save({ name: 'x'.repeat(5000), ownerId: 'u' });
    const element = { projectId: project.id, type: 'rect', ...STYLE, zIndex: 1.5, morphId: 'm'.repeat(300) };
    const { id } = await db.getRepository(ElementEntity).save(element as Partial<ElementEntity>);
    expect(await db.getRepository(ElementEntity).findOneByOrFail({ id })).toMatchObject(element);
  });
});

describe('copying the database', () => {
  const file = join(dir, 'app.sqlite');
  const rowsOf = async (db: DataSource): Promise<Record<string, unknown>> => {
    const out: Record<string, unknown> = {};
    for (const { tableName, primaryColumns } of db.entityMetadatas) {
      const order = primaryColumns.map((c) => `"${c.databaseName}"`).join(', ');
      const rows = await db.query<Array<Record<string, unknown>>>(`SELECT * FROM "${tableName}" ORDER BY ${order}`);
      // SQLite's own clock leaves out the milliseconds.
      const date = (v: unknown): unknown => (typeof v === 'string' ? v.replace(/^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)$/, '$1.000') : v);
      out[tableName] = rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, date(v)])));
    }
    return out;
  };

  beforeAll(async () => {
    const db = await openDatabase(file, { write: true });
    const project = await db.getRepository(Project).save({ name: 'Shop', ownerId: 'u', archived: true, revision: 41 });
    await db.getRepository(Project).save({ name: 'Old', ownerId: null, deletedAt: new Date(1_790_000_000_123) });
    const table = await db.getRepository(TableEntity).save({ projectId: project.id, name: 'orders', x: 12.25 });
    for (let i = 0; i < 230; i++) {
      await db.getRepository(ColumnEntity).insert({ tableId: table.id, name: `c${i}`, dataTypeName: 'INT', orderIndex: i, isNullable: i % 2 === 0 });
    }
    const text = 'Zoë "quoted" 🎉\nline two';
    await db.getRepository(ElementEntity).insert({ projectId: project.id, type: 'text', text, zIndex: 3, ...STYLE });
    await db.getRepository(ProjectImageEntity).insert({ projectId: project.id, mimeType: 'image/png', data: Buffer.from([0, 255, 1, 128]) });
    await db.destroy();
  });

  it('brings every row to PostgreSQL and back, unchanged', async () => {
    const sqlite = await openDatabase(file, { write: false });
    const postgres = await freshPostgres();
    const back = await openDatabase(join(dir, 'back.sqlite'), { write: true });
    try {
      const report = await copyDatabase(sqlite, postgres);
      expect(Object.fromEntries(report.filter((t) => t.rows).map((t) => [t.table, t.rows]))).toEqual({
        projects: 2,
        tables: 1,
        columns: 230,
        elements: 1,
        project_images: 1,
      });
      await expect(copyDatabase(sqlite, postgres)).rejects.toThrow('already has data');
      await copyDatabase(postgres, back);
      expect(await rowsOf(back)).toEqual(await rowsOf(sqlite));
    } finally {
      await Promise.all([sqlite.destroy(), postgres.destroy(), back.destroy()]);
    }
  });

  it('copies what an older, untidy database holds', async () => {
    const old = join(dir, 'old.sqlite');
    const db = await openDatabase(old, { write: true });
    await db.query('PRAGMA foreign_keys = OFF');
    await db.query('DROP TABLE project_version_files');
    await db.query('DROP TABLE project_versions');
    await db.query('ALTER TABLE projects DROP COLUMN deletedAt');
    await db.query(`INSERT INTO projects (id, name, ownerId) VALUES ('p1', ?, 'u')`, ['a\0b']);
    await db.query(`INSERT INTO tables (id, projectId, name) VALUES ('t1', 'p1', 't'), ('lost', 'gone', 't')`);
    await db.query(`INSERT INTO columns (id, tableId, name, dataTypeName, orderIndex) VALUES ('c1', 't1', 'c', 'INT', 1.4), ('c2', 'lost', 'c', 'INT', 0)`);
    await db.destroy();

    const [sqlite, postgres] = [await openDatabase(old, { write: false }), await freshPostgres()];
    try {
      const report = await copyDatabase(sqlite, postgres);
      expect(report.filter((t) => t.rows || t.orphans)).toEqual([
        { table: 'projects', rows: 1, orphans: 0, adjusted: 1 },
        { table: 'tables', rows: 1, orphans: 1, adjusted: 0 },
        { table: 'columns', rows: 1, orphans: 1, adjusted: 1 },
      ]);
      expect(await postgres.getRepository(Project).findOneByOrFail({ id: 'p1' })).toMatchObject({ name: 'ab', deletedAt: null });
    } finally {
      await Promise.all([sqlite.destroy(), postgres.destroy()]);
    }
  });

  it('happens on the first start when asked, and is never forgotten silently', async () => {
    const postgres = await freshPostgres();
    const log = jest.fn();
    try {
      await expect(fillFromSqlite(postgres, { DATABASE_PATH: file, DATABASE_COPY_FROM: '' }, log)).rejects.toThrow('DATABASE_COPY_FROM');
      await fillFromSqlite(postgres, { DATABASE_PATH: file, DATABASE_COPY_FROM: 'none' }, log);
      await fillFromSqlite(postgres, { DATABASE_PATH: join(dir, 'no-such.sqlite'), DATABASE_COPY_FROM: '' }, log);
      expect(existsSync(join(dir, 'no-such.sqlite'))).toBe(false);
      expect(await postgres.getRepository(Project).count()).toBe(0);
      await fillFromSqlite(postgres, { DATABASE_PATH: file, DATABASE_COPY_FROM: file }, log);
      expect(await postgres.getRepository(Project).count({ withDeleted: true })).toBe(2);
      // The next start finds data and leaves it alone, whatever became of the file.
      await fillFromSqlite(postgres, { DATABASE_PATH: file, DATABASE_COPY_FROM: 'moved-away.sqlite' }, log);
    } finally {
      await postgres.destroy();
    }
  });
});
