import { DataSource } from 'typeorm';
import { Project } from './project.entity';
import { ProjectThemesEntity } from './project-themes.entity';
import { mergeThemes, moveLegacyThemes, readThemesJson, writeThemesJson } from './project-themes';
import { GraphLoaderService } from '../common/graph-loader.service';
import { TableEntity } from '../schema/tables/table.entity';
import { RelationshipEntity } from '../schema/relationships/relationship.entity';
import { ElementEntity } from '../canvas/elements/element.entity';
import { SequenceDiagramEntity } from '../canvas/sequence/sequence-diagram.entity';
import { LifelineEntity } from '../canvas/sequence/lifeline.entity';
import { SequenceMessageEntity } from '../canvas/sequence/sequence-message.entity';

describe('project themes out of the projects row (perf round 2, PS-2)', () => {
  let ds: DataSource;
  let id: string;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [__dirname + '/../../**/*.entity.ts'],
      synchronize: true,
    });
    await ds.initialize();
    id = (await ds.getRepository(Project).save({ name: 'P' })).id;
  });
  afterEach(() => ds.destroy());

  const legacy = async () =>
    ((await ds.query('SELECT "themesJson" AS j FROM projects WHERE id = ?', [id])) as Array<{ j: string | null }>)[0].j;

  it('writes to project_themes, never to the projects row', async () => {
    await writeThemesJson(ds.manager, id, '[{"id":"a"}]');
    expect(await readThemesJson(ds.manager, id)).toBe('[{"id":"a"}]');
    expect(await legacy()).toBeNull();
    // A normal project load doesn't carry the library.
    expect((await ds.getRepository(Project).findOneByOrFail({ id })).themesJson).toBeUndefined();
    await writeThemesJson(ds.manager, id, null);
    expect(await readThemesJson(ds.manager, id)).toBeNull();
    expect(await ds.getRepository(ProjectThemesEntity).count()).toBe(0);
  });

  it('boot moves old values over, once; an old value written later wins until rewritten', async () => {
    await ds.query('UPDATE projects SET "themesJson" = ? WHERE id = ?', ['[{"id":"old"}]', id]);
    expect(await readThemesJson(ds.manager, id)).toBe('[{"id":"old"}]');
    expect(await moveLegacyThemes(ds.manager)).toBe(1);
    expect(await moveLegacyThemes(ds.manager)).toBe(0);
    expect(await legacy()).toBeNull();
    expect(await readThemesJson(ds.manager, id)).toBe('[{"id":"old"}]');
    // An older instance still running during a deploy writes the old column: newer, so it wins.
    await ds.query('UPDATE projects SET "themesJson" = ? WHERE id = ?', ['[{"id":"older-instance"}]', id]);
    expect(await readThemesJson(ds.manager, id)).toBe('[{"id":"older-instance"}]');
    await writeThemesJson(ds.manager, id, '[{"id":"new"}]');
    expect(await readThemesJson(ds.manager, id)).toBe('[{"id":"new"}]');
  });

  it('the project graph carries the library from either place', async () => {
    const loader = new GraphLoaderService(
      ds.getRepository(Project),
      ds.getRepository(TableEntity),
      ds.getRepository(RelationshipEntity),
      ds.getRepository(ElementEntity),
      ds.getRepository(SequenceDiagramEntity),
      ds.getRepository(LifelineEntity),
      ds.getRepository(SequenceMessageEntity),
    );
    const theme = { id: 'custom-1', name: 'Mine', colors: {}, fonts: {} };
    await ds.query('UPDATE projects SET "themesJson" = ? WHERE id = ?', [JSON.stringify([theme]), id]);
    expect((await loader.graph(id, 'OWNER' as never)).schema.themes).toEqual([theme]);
    await moveLegacyThemes(ds.manager);
    expect((await loader.graph(id, 'OWNER' as never)).schema.themes).toEqual([theme]);
  });

  it('goes with its project', async () => {
    await writeThemesJson(ds.manager, id, '[]');
    await ds.getRepository(Project).delete({ id });
    expect(await ds.getRepository(ProjectThemesEntity).count()).toBe(0);
  });
});

describe('mergeThemes (PATCH /projects/:id/themes, perf round 2 PN-9)', () => {
  const t = (id: string, name = id) => ({ id, name }) as never;
  it('replaces in place, appends new records, drops removed ones, keeps the rest', () => {
    const out = mergeThemes([t('a'), t('b'), t('c')], [t('b', 'B2'), t('d')], ['c']);
    expect(out).toEqual([t('a'), t('b', 'B2'), t('d')]);
  });
  it('two editors saving different records keep both', () => {
    const stored = [t('a'), t('b')];
    const afterOne = mergeThemes(stored, [t('a', 'A1')], []);
    expect(mergeThemes(afterOne, [t('b', 'B1')], [])).toEqual([t('a', 'A1'), t('b', 'B1')]);
  });
});

