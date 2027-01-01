import { PROJECT_EXPORT_FORMAT, PROJECT_EXPORT_VERSION } from '@devdesigner/shared';
import { ACCESS_REVOKED_EVENT } from '../../platform/realtime/access-events';
import { SyncLinkEntity, SyncRemoteEntity } from '../../platform/sync/sync.entity';
import { OWNER, projectServices, sampleFile } from '../versions/testing';
import { Project } from './project.entity';

const DAY = 24 * 60 * 60_000;

describe('trash', () => {
  let s: Awaited<ReturnType<typeof projectServices>>;
  let id: string;

  beforeEach(async () => {
    s = await projectServices({ QUOTA_PROJECTS_PER_OWNER: 2 });
    const file = { ...sampleFile(), format: PROJECT_EXPORT_FORMAT, version: PROJECT_EXPORT_VERSION };
    id = (await s.projects.importProject(file, OWNER)).id;
  });
  afterEach(() => s.close());

  it('takes a project out of sight for everybody, and gives it back whole', async () => {
    const [listed] = await s.projects.list(OWNER);
    const revoked: unknown[] = [];
    s.events.on(ACCESS_REVOKED_EVENT, (e) => revoked.push(e));
    await s.trash.trash(id);
    expect(revoked).toEqual([{ projectId: id }]);
    expect(await s.projects.list(OWNER)).toEqual([]);
    expect(await s.projects.revisions(OWNER)).toEqual({});
    await expect(s.graphs.graph(id, 'OWNER')).rejects.toThrow('not found');
    const { days, projects } = await s.trash.list(OWNER);
    expect(days).toBe(30);
    expect(projects).toMatchObject([{ id, name: 'Shop', updatedAt: listed.updatedAt, deletedAt: expect.any(String) }]);

    expect(await s.trash.restore(OWNER, id)).toEqual(listed);
    expect((await s.graphs.graph(id, 'OWNER')).schema.elements).toHaveLength(2);
    expect((await s.trash.list(OWNER)).projects).toEqual([]);
  });

  it("is only its owner's, and only for projects in it", async () => {
    await expect(s.trash.restore(OWNER, id)).rejects.toThrow('not in your trash');
    await expect(s.trash.purge(OWNER, id)).rejects.toThrow('not in your trash');
    await s.trash.trash(id);
    for (const who of ['guest:other', null]) {
      expect((await s.trash.list(who)).projects).toEqual([]);
      await expect(s.trash.restore(who, id)).rejects.toThrow('not in your trash');
      await expect(s.trash.purge(who, id)).rejects.toThrow('not in your trash');
    }
  });

  it('is emptied by hand or when the time is up, files and all', async () => {
    await s.versions.record(id, 'auto');
    await s.trash.trash(id);
    expect(await s.trash.sweep(Date.now() + 29 * DAY)).toBe(0);
    expect(await s.trash.sweep(Date.now() + 31 * DAY)).toBe(1);
    expect(await s.ds.getRepository(Project).count({ withDeleted: true })).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(s.store.files.size).toBe(0);
    const other = (await s.projects.create({ name: 'Other' }, OWNER)).id;
    await s.trash.trash(other);
    await s.trash.empty(OWNER);
    expect(await s.ds.getRepository(Project).count({ withDeleted: true })).toBe(0);
  });

  it('makes room for a new project, and says so when there is none to come back to', async () => {
    const second = await s.projects.create({ name: 'Second' }, OWNER);
    await s.trash.trash(id);
    await s.projects.create({ name: 'Third' }, OWNER);
    await expect(s.trash.restore(OWNER, id)).rejects.toThrow('Project limit reached');
    await s.trash.trash(second.id);
    await expect(s.trash.restore(OWNER, id)).resolves.toMatchObject({ id });
  });

  it("removes a desktop copy of a server's project at once (its ids are needed to download it again)", async () => {
    const remote = await s.ds.getRepository(SyncRemoteEntity).save({ ownerId: OWNER, name: 'Cloud', url: 'https://c.example/api', token: 't' });
    await s.ds.getRepository(SyncLinkEntity).save({ projectId: id, remoteId: remote.id });
    await s.trash.trash(id);
    expect(await s.ds.getRepository(Project).count({ withDeleted: true })).toBe(0);
  });

  it('goes with the account', async () => {
    await s.trash.trash(id);
    await s.projects.removeAllOwnedBy({ userId: OWNER });
    expect(await s.ds.getRepository(Project).count({ withDeleted: true })).toBe(0);
  });
});
