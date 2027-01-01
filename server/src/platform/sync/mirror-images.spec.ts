// Pictures of a synced project load on this computer: the editor shows the server's graph,
// so it asks for the files by the server's image ids.
import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, type Repository } from 'typeorm';
import type { SchemaModel } from '@devdesigner/shared';
import { AccessCache } from '../../collaboration/access/access-cache';
import { EntityProjectResolver, setRemoteEntityFallback } from '../../collaboration/access/entity-project-resolver';
import { ElementEntity } from '../../projects/canvas/elements/element.entity';
import { ProjectImageEntity } from '../../projects/canvas/images/project-image.entity';
import { writeSchemaInto } from '../../projects/project-file/project-import.writer';
import { Project } from '../../projects/projects/project.entity';
import type { ProjectsService } from '../../projects/projects/projects.service';
import { RefreshSyncMirrors1798412400000 } from '../database/migrations/1798412400000-RefreshSyncMirrors';
import type { SyncRelay } from './sync-relay';
import { SyncLinkEntity, SyncRemoteEntity } from './sync.entity';
import { SyncService } from './sync.service';

const FILE = '11111111-1111-4111-8111-111111111111';
const PICTURE = '22222222-2222-4222-8222-222222222222';

const schema = {
  tables: [],
  relationships: [],
  elements: [
    {
      id: PICTURE,
      type: 'image',
      fileId: FILE,
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      angle: 0,
      zIndex: 0,
      strokeColor: '#000000',
      backgroundColor: 'transparent',
      fillStyle: 'none',
      strokeWidth: 1,
      strokeStyle: 'solid',
      opacity: 100,
    },
  ],
  sequenceDiagrams: [],
  lifelines: [],
  sequenceMessages: [],
  notes: [],
} as unknown as SchemaModel;

describe('images of a mirrored project', () => {
  let ds: DataSource;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [__dirname + '/../../**/*.entity.ts'],
      synchronize: true,
    });
    await ds.initialize();
  });
  afterEach(() => ds.destroy());

  const newProject = async (revision = 0) => (await ds.getRepository(Project).save({ name: 'P', revision })).id;
  const write = (projectId: string, keepImageIds: boolean) =>
    ds.transaction((m) =>
      writeSchemaInto(m, projectId, schema, {
        images: [{ id: FILE, mimeType: 'image/png', data: Buffer.from('png') }],
        keepIds: true,
        keepImageIds,
      }),
    );

  it("keep the server's file ids, on the file and on the element", async () => {
    const projectId = await newProject();
    await write(projectId, true);
    expect(await ds.getRepository(ProjectImageEntity).findOneBy({ projectId })).toMatchObject({ id: FILE });
    expect(await ds.getRepository(ElementEntity).findOneBy({ id: PICTURE })).toMatchObject({ fileId: FILE });
  });

  it('get fresh file ids when that is not asked for (restores)', async () => {
    const projectId = await newProject();
    await write(projectId, false);
    const file = await ds.getRepository(ProjectImageEntity).findOneByOrFail({ projectId });
    expect(file.id).not.toBe(FILE);
    expect(await ds.getRepository(ElementEntity).findOneBy({ id: PICTURE })).toMatchObject({ fileId: file.id });
  });

  it('are written again for mirrors from before, except where that could conflict', async () => {
    const remote = await ds
      .getRepository(SyncRemoteEntity)
      .save({ ownerId: 'u1', name: 'Cloud', url: 'https://cloud.example/api', token: 't' });
    const link = async (revision: number, localRevisionAtMirror: number, withImage: boolean) => {
      const projectId = await newProject(revision);
      if (withImage) await ds.getRepository(ProjectImageEntity).save({ projectId, mimeType: 'image/png' });
      await ds
        .getRepository(SyncLinkEntity)
        .save({ projectId, remoteId: remote.id, mirroredRevision: 40, localRevisionAtMirror });
      return projectId;
    };
    const inStep = await link(7, 7, true);
    const editedOffline = await link(8, 7, true);
    const noImages = await link(7, 7, false);

    const runner = ds.createQueryRunner();
    await new RefreshSyncMirrors1798412400000().up(runner);
    await runner.release();

    const revisionOf = async (projectId: string) =>
      (await ds.getRepository(SyncLinkEntity).findOneByOrFail({ projectId })).mirroredRevision;
    expect(await revisionOf(inStep)).toBe(-1);
    expect(await revisionOf(editedOffline)).toBe(40);
    expect(await revisionOf(noImages)).toBe(40);
  });
});

describe('an item this computer has not mirrored yet', () => {
  /** Resolve an unknown image id with these projects synced and `open` ones in an editor. */
  async function resolveWith(synced: string[], open: string[]): Promise<string> {
    const links = synced.map((projectId) => ({ projectId, remoteId: 'r1', status: 'live', autoSync: true }));
    const service = new SyncService(
      { find: async () => [], findOne: async () => null } as unknown as Repository<SyncRemoteEntity>,
      { find: async () => links } as unknown as Repository<SyncLinkEntity>,
      {} as Repository<Project>,
      {} as ProjectsService,
      {
        clientIdOf: () => 'relay-client',
        isOpenHere: (id: string) => open.includes(id),
        closeAll: () => undefined,
      } as unknown as SyncRelay,
      new ConfigService({ DESKTOP: 'true' }),
    );
    await service.onApplicationBootstrap();
    const nothingHere = { getRepository: () => ({ findOne: async () => null }) } as unknown as DataSource;
    try {
      return await new EntityProjectResolver(nothingHere, new AccessCache(new ConfigService({}))).projectIdOf('image', FILE);
    } finally {
      service.onModuleDestroy();
    }
  }
  afterEach(() => setRemoteEntityFallback(null));

  it('belongs to the only synced project', async () => {
    expect(await resolveWith(['a'], [])).toBe('a');
  });

  it('belongs to the one that is open when several projects are synced', async () => {
    expect(await resolveWith(['a', 'b', 'c'], ['b'])).toBe('b');
  });

  it('is not guessed when several are open, or none', async () => {
    await expect(resolveWith(['a', 'b', 'c'], ['a', 'b'])).rejects.toBeInstanceOf(NotFoundException);
    await expect(resolveWith(['a', 'b'], [])).rejects.toBeInstanceOf(NotFoundException);
  });
});
