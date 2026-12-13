import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { Project } from '../../projects/projects/project.entity';
import type { ProjectsService } from '../../projects/projects/projects.service';
import { normalizeRemoteUrl, RemoteClient } from './remote-client';
import type { SyncRelay } from './sync-relay';
import type { SyncLinkEntity, SyncRemoteEntity } from './sync.entity';
import { SyncService } from './sync.service';
import { TokenCipher } from './token-cipher';

/** Security round 2, AU-3: a stored token never follows the remote to a new server. */
describe('remote URLs (security round 2, AU-13)', () => {
  it('needs https unless the server is on this machine or a local test name', () => {
    expect(() => normalizeRemoteUrl('http://devdesigner.example.com')).toThrow(/https/);
    expect(() => normalizeRemoteUrl('http://203.0.113.5:3000')).toThrow(/https/);
    expect(() => normalizeRemoteUrl('http://172.32.0.1')).toThrow(/https/);
    expect(normalizeRemoteUrl('https://devdesigner.example.com')).toBe('https://devdesigner.example.com/api');
    for (const ok of ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000', 'http://box.local', 'http://app.test', 'http://a.localhost', 'http://192.168.1.20:3000', 'http://10.0.0.5', 'http://100.101.1.2', 'http://[fd12::1]']) {
      expect(normalizeRemoteUrl(ok)).toMatch(/\/api$/);
    }
  });
});

describe('SyncService.updateRemote', () => {
  const remote = {
    id: 'r1',
    ownerId: 'u1',
    name: 'Cloud',
    url: 'https://cloud.example.com/api',
    token: 'dd_stored',
    account: 'me',
    createdAt: new Date(0),
  } as SyncRemoteEntity;

  let me: jest.SpyInstance;
  let service: SyncService;

  beforeEach(() => {
    const remotes = {
      findOne: jest.fn().mockResolvedValue({ ...remote }),
      save: jest.fn((r: SyncRemoteEntity) => Promise.resolve(r)),
    } as unknown as Repository<SyncRemoteEntity>;
    const links = { find: jest.fn().mockResolvedValue([]) } as unknown as Repository<SyncLinkEntity>;
    service = new SyncService(
      remotes,
      links,
      {} as Repository<Project>,
      {} as ProjectsService,
      { close: jest.fn() } as unknown as SyncRelay,
      new ConfigService({}),
    );
    // No keychain key: tokens pass through unencrypted.
    (service as unknown as { cipher: TokenCipher }).cipher = new TokenCipher('');
    me = jest.spyOn(RemoteClient.prototype, 'me').mockResolvedValue({ email: 'me@x', displayName: 'Me' } as never);
  });

  afterEach(() => me.mockRestore());

  it('refuses a new server without a new token, and sends the stored token nowhere', async () => {
    await expect(
      service.updateRemote('u1', 'r1', { url: 'https://evil.example' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(me).not.toHaveBeenCalled();
  });

  it('accepts a new server together with a new token', async () => {
    const out = await service.updateRemote('u1', 'r1', { url: 'https://other.example', token: 'dd_new' });
    expect(out.url).toBe('https://other.example/api');
    expect(me).toHaveBeenCalledTimes(1);
  });

  it('keeps the stored token for a path change on the same server', async () => {
    const out = await service.updateRemote('u1', 'r1', { url: 'https://cloud.example.com/devdesigner' });
    expect(out.url).toBe('https://cloud.example.com/devdesigner/api');
    expect(me).toHaveBeenCalledTimes(1);
  });
});

/** Perf round 2, PS-16: a poll that finds nothing to do writes nothing. */
describe('SyncService poll', () => {
  const remote = {
    id: 'r1',
    ownerId: 'u1',
    name: 'Cloud',
    url: 'https://cloud.example.com/api',
    token: 'dd_stored',
  } as SyncRemoteEntity;

  function setup(link: Partial<SyncLinkEntity>, remoteRevision: number) {
    const links = {
      find: jest.fn().mockResolvedValue([
        { projectId: 'p-poll', remoteId: 'r1', autoSync: true, lastError: null, ...link },
      ]),
      save: jest.fn((l: SyncLinkEntity) => Promise.resolve(l)),
    };
    const relay = { ensure: jest.fn(), close: jest.fn() };
    const service = new SyncService(
      { findOne: jest.fn().mockResolvedValue({ ...remote }) } as unknown as Repository<SyncRemoteEntity>,
      links as unknown as Repository<SyncLinkEntity>,
      {} as Repository<Project>,
      {} as ProjectsService,
      relay as unknown as SyncRelay,
      new ConfigService({}),
    );
    (service as unknown as { cipher: TokenCipher }).cipher = new TokenCipher('');
    const list = jest
      .spyOn(RemoteClient.prototype, 'listProjects')
      .mockResolvedValue([{ id: 'p-poll', revision: remoteRevision }] as never);
    return { service, links, relay, list };
  }

  afterEach(() => jest.restoreAllMocks());

  it('does not rewrite a live link that is in step with the server', async () => {
    const { service, links, relay } = setup(
      { status: 'live', mirroredRevision: 5, localRevisionAtMirror: 0 },
      5,
    );
    await service.checkAll();
    expect(links.save).not.toHaveBeenCalled();
    expect(relay.ensure).toHaveBeenCalledWith('p-poll', expect.anything(), 'dd_stored');
  });

  it('still saves when the link comes back from offline', async () => {
    const { service, links } = setup(
      { status: 'offline', mirroredRevision: 5, localRevisionAtMirror: 0, lastError: 'down' },
      5,
    );
    await service.checkAll();
    expect(links.save).toHaveBeenCalledWith(expect.objectContaining({ status: 'live', lastError: null }));
  });
});
