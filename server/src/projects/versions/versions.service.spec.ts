import { PROJECT_MUTATION_EVENT, PROJECT_EXPORT_FORMAT, PROJECT_EXPORT_VERSION, type MutationEvent } from '@devdesigner/shared';
import { bumpProjectRevision } from '../../platform/http/project-revision';
import { ElementEntity } from '../canvas/elements/element.entity';
import { ProjectImageEntity } from '../canvas/images/project-image.entity';
import { TableEntity } from '../schema/tables/table.entity';
import { projectServices, sampleFile, OWNER } from './testing';
import { ProjectVersionEntity } from './project-version.entity';
import { IDLE_MS, LONGEST_MS, VersionRecorder } from './version-recorder.service';
import { versionsToDrop, type RetainedVersion } from './version-retention';

type Services = Awaited<ReturnType<typeof projectServices>>;

describe('version history', () => {
  let s: Services;
  let id: string;

  beforeEach(async () => {
    s = await projectServices();
    const file = { ...sampleFile(), format: PROJECT_EXPORT_FORMAT, version: PROJECT_EXPORT_VERSION };
    id = (await s.projects.importProject(file, OWNER)).id;
  });
  afterEach(() => s.close());

  /** Delete everything on the canvas, as a person would. */
  const clear = async (): Promise<void> => {
    await s.ds.getRepository(ElementEntity).delete({ projectId: id });
    await s.ds.getRepository(TableEntity).delete({ projectId: id });
    bumpProjectRevision(id);
  };

  it('records what is there, once', async () => {
    const first = await s.versions.record(id, 'auto');
    expect(first).toMatchObject({ kind: 'auto', name: null, tables: 1, elements: 2, slides: 0 });
    expect(await s.versions.isCurrent(id)).toBe(true);
    // A rename moves the revision but not the content.
    bumpProjectRevision(id);
    expect(await s.versions.isCurrent(id)).toBe(false);
    expect((await s.versions.record(id, 'auto'))?.id).toBe(first?.id);
    expect(await s.versions.isCurrent(id)).toBe(true);
    expect(await s.versions.list(id)).toHaveLength(1);
  });

  it('brings everything back under the same ids, pictures included, and can be undone', async () => {
    const before = (await s.graphs.graph(id, 'OWNER')).schema;
    const version = await s.versions.record(id, 'auto');
    await clear();
    // The picture's file goes with the picture, as the orphan sweep would do a day later.
    await s.ds.getRepository(ProjectImageEntity).delete({ projectId: id });
    await s.images.releaseFiles(s.store.files.keys());
    expect(s.store.files.size).toBe(1);

    const heard: MutationEvent[] = [];
    s.events.on(PROJECT_MUTATION_EVENT, (e: MutationEvent) => heard.push(e));
    // Nothing was left to come back to.
    expect(await s.versions.restore(id, version!.id)).toEqual({ schema: before, previousId: null });
    expect(heard.map((e) => e.mutation.kind)).toEqual(['project.replaced']);
    expect(await s.ds.getRepository(ProjectImageEntity).count({ where: { projectId: id } })).toBe(1);

    // Going back to an older version while there is work on the canvas keeps that work.
    await s.ds.getRepository(TableEntity).update({ projectId: id }, { name: 'people' });
    bumpProjectRevision(id);
    const { previousId } = await s.versions.restore(id, version!.id);
    expect((await s.versions.list(id))[0]).toMatchObject({ id: previousId, kind: 'restore' });
    expect((await s.versions.restore(id, previousId!)).schema.tables[0].name).toBe('people');
  });

  it('opens as a project file with its pictures', async () => {
    const version = await s.versions.record(id, 'named', 'Before the review');
    await clear();
    const file = await s.versions.file(id, version!.id);
    expect(file.images).toHaveLength(1);
    const copy = await s.projects.importProject(file, OWNER);
    const graph = await s.graphs.graph(copy.id, 'OWNER');
    expect(graph.schema.tables[0].name).toBe('users');
    expect(graph.schema.elements).toHaveLength(2);
  });

  it('does not record an empty project, unless somebody names it', async () => {
    await clear();
    expect(await s.versions.record(id, 'auto')).toBeNull();
    expect(await s.versions.record(id, 'named', 'Empty')).toMatchObject({ name: 'Empty', tables: 0 });
  });

  it('naming the current state keeps the version already recorded', async () => {
    const auto = await s.versions.record(id, 'auto');
    const named = await s.versions.record(id, 'named', 'v1');
    expect(named).toMatchObject({ id: auto!.id, kind: 'named', name: 'v1' });
    expect(await s.versions.record(id, 'named', 'v1 again')).not.toMatchObject({ id: auto!.id });
    expect(await s.versions.rename(id, named!.id, null)).toMatchObject({ kind: 'auto', name: null });
  });

  it('lets go of files with the version that held them, and only then', async () => {
    const version = await s.versions.record(id, 'auto');
    await clear();
    await s.ds.getRepository(ProjectImageEntity).delete({ projectId: id });
    await s.versions.remove(id, version!.id);
    expect(s.store.files.size).toBe(0);
  });

  it("never reads another project's version", async () => {
    const version = await s.versions.record(id, 'auto');
    const other = await s.projects.create({ name: 'Other' }, OWNER);
    await expect(s.versions.schemaOf(other.id, version!.id)).rejects.toThrow('no longer there');
    await expect(s.versions.restore(other.id, version!.id)).rejects.toThrow('no longer there');
    await expect(s.versions.remove(other.id, version!.id)).rejects.toThrow('no longer there');
  });

  it('duplicating a project copies what is in it', async () => {
    const copy = await s.projects.duplicate(id);
    expect(copy.name).toBe('Shop (copy)');
    const { schema } = await s.graphs.graph(copy.id, 'OWNER');
    expect(schema.tables.map((t) => t.name)).toEqual(['users']);
    expect(schema.elements.map((e) => e.type)).toEqual(['rectangle', 'image']);
    expect(schema.elements[0].id).not.toBe((await s.graphs.graph(id, 'OWNER')).schema.elements[0].id);
    // The copy stands on its own.
    await s.projects.remove(id);
    expect(s.store.files.size).toBe(1);
  });

  describe('is recorded', () => {
    const count = () => s.ds.getRepository(ProjectVersionEntity).count({ where: { projectId: id } });

    it('when a project is opened with changes no version shows, but not for viewers', async () => {
      const recorder = new VersionRecorder(s.versions);
      recorder.onRead({ projectId: id, accessLevel: 'VIEW' });
      await recorder.settled();
      expect(await count()).toBe(0);
      recorder.onRead({ projectId: id, accessLevel: 'OWNER' });
      await recorder.settled();
      expect(await count()).toBe(1);
    });

    it('when work pauses, and now and then while it does not', async () => {
      const recorder = new VersionRecorder(s.versions);
      const start = Date.now();
      recorder.onChange({ projectId: id }, start);
      recorder.tick(start + IDLE_MS - 1);
      await recorder.settled();
      expect(await count()).toBe(0);
      recorder.tick(start + IDLE_MS);
      await recorder.settled();
      expect(await count()).toBe(1);

      await s.ds.getRepository(TableEntity).update({ projectId: id }, { name: 'people' });
      for (let t = 0; t <= LONGEST_MS; t += 30_000) recorder.onChange({ projectId: id }, start + t);
      recorder.tick(start + LONGEST_MS);
      await recorder.settled();
      expect(await count()).toBe(2);
    });

    it('quietly gives up on a project that is gone', async () => {
      const recorder = new VersionRecorder(s.versions);
      recorder.onChange({ projectId: id }, 0);
      await s.projects.remove(id);
      recorder.tick();
      await expect(recorder.settled()).resolves.toBeUndefined();
    });
  });
});

describe('versionsToDrop', () => {
  const HOUR = 3_600_000;
  const now = Date.UTC(2026, 5, 30, 12, 0);
  const version = (id: string, hoursAgo: number, more: Partial<RetainedVersion> = {}): RetainedVersion => ({
    id,
    kind: 'auto',
    createdAt: now - hoursAgo * HOUR,
    bytes: 10,
    files: [],
    ...more,
  });
  const drop = (list: RetainedVersion[], maxBytes = 0) => versionsToDrop(list, now, { days: 30, maxBytes }).sort();

  it('keeps the last day whole, then the latest of each hour, then of each day', () => {
    expect(drop([version('a', 0.1), version('b', 0.2), version('c', 23.9)])).toEqual([]);
    expect(drop([version('late', 47.1), version('early', 47.6), version('other', 49.5)])).toEqual(['early']);
    expect(drop([version('late', 24 * 10 + 1), version('early', 24 * 10 + 5), version('other', 24 * 12)])).toEqual(['early']);
    expect(drop([version('old', 24 * 31), version('kept', 24 * 31, { kind: 'named' })])).toEqual(['old']);
  });

  it('past the size limit drops the oldest unnamed ones, counting a shared file once', () => {
    const film = [{ sha256: 'x', byteSize: 100 }];
    const list = [version('1', 1, { files: film }), version('2', 2, { files: film }), version('3', 3, { files: [{ sha256: 'y', byteSize: 100 }] })];
    expect(drop(list, 130)).toEqual(['3']);
    expect(drop([...list.slice(0, 2), { ...list[2], kind: 'named' }], 130)).toEqual([]);
  });
});
