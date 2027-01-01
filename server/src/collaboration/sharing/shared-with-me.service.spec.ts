import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { Project } from '../../projects/projects/project.entity';
import { ShareLink } from './share-link.entity';
import { SharedProjectVisit } from './shared-project-visit.entity';
import { SharedWithMeService } from './shared-with-me.service';
import { hashShareToken } from './share-token';
import { ACCOUNT_DELETED_EVENT } from '../../identity/auth/auth.types';

/** Shared-with-me visits on a real SQLite (perf round 2 PS-5, security round 2 AZ-9). */
describe('SharedWithMeService visits', () => {
  let ds: DataSource;
  let service: SharedWithMeService;
  let linkId: string;
  let projectId: string;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Project, ShareLink, SharedProjectVisit],
      synchronize: true,
    });
    await ds.initialize();
    const project = await ds.getRepository(Project).save({ name: 'p', ownerId: 'owner', type: 'ERD' } as Partial<Project>);
    projectId = project.id;
    const link = await ds
      .getRepository(ShareLink)
      .save({ projectId, accessLevel: 'VIEW', tokenHash: hashShareToken('tok') } as Partial<ShareLink>);
    linkId = link.id;
    service = new SharedWithMeService(
      ds.getRepository(SharedProjectVisit),
      ds.getRepository(ShareLink),
      ds.getRepository(Project),
      new ConfigService({ JWT_SECRET: 'x'.repeat(40) }),
    );
  });

  afterEach(() => ds.destroy());

  it('inserts once, then throttles repeat opens of the same link', async () => {
    const spy = jest.spyOn(ds.getRepository(Project), 'findOne');
    await service.recordVisit('viewer', projectId, linkId, 'tok');
    await service.recordVisit('viewer', projectId, linkId, 'tok');
    await service.recordVisit('viewer', projectId, linkId, 'tok');
    expect(await ds.getRepository(SharedProjectVisit).count()).toBe(1);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('upserts lastOpenedAt on a later open (one row per user and link)', async () => {
    await service.recordVisit('viewer', projectId, linkId, 'tok');
    const visits = ds.getRepository(SharedProjectVisit);
    await visits.update({ userId: 'viewer' }, { lastOpenedAt: new Date(0) });
    // A fresh service (restart) is not throttled.
    const again = new SharedWithMeService(
      visits,
      ds.getRepository(ShareLink),
      ds.getRepository(Project),
      new ConfigService({ JWT_SECRET: 'x'.repeat(40) }),
    );
    await again.recordVisit('viewer', projectId, linkId, 'tok');
    const rows = await visits.find();
    expect(rows).toHaveLength(1);
    expect(rows[0].lastOpenedAt.getTime()).toBeGreaterThan(0);
  });

  it('does not record the owner, and lists the visit for the viewer', async () => {
    await service.recordVisit('owner', projectId, linkId, 'tok');
    expect(await ds.getRepository(SharedProjectVisit).count()).toBe(0);
    await service.recordVisit('viewer', projectId, linkId, 'tok');
    const list = await service.list('viewer');
    expect(list.map((e) => e.projectId)).toEqual([projectId]);
  });

  it('deletes the visits of a deleted account', async () => {
    await service.recordVisit('viewer', projectId, linkId, 'tok');
    await service.onAccountDeleted({ userId: 'viewer' });
    expect(await ds.getRepository(SharedProjectVisit).count()).toBe(0);
    expect(ACCOUNT_DELETED_EVENT).toBe('account.deleted');
  });
});
