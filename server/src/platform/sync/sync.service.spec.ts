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
      .spyOn(RemoteClient.prototype, 'revisions')
      .mockResolvedValue(new Map([['p-poll', remoteRevision]]));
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

/** Perf round 2, RP5.2 / PS-1: a cheap revisions poll, and pulls without media already here. */
describe('desktop sync pulls (RP5.2)', () => {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('polls GET /projects/revisions, and the project lists on a server without it', async () => {
    const calls: string[] = [];
    const modern = new RemoteClient('https://new.example/api', 't', (async (url: string) => {
      calls.push(url);
      return json(200, { revisions: { p1: 7 } });
    }) as unknown as typeof fetch);
    expect(await modern.revisions()).toEqual(new Map([['p1', 7]]));
    expect(calls).toEqual(['https://new.example/api/projects/revisions']);

    calls.length = 0;
    const older = new RemoteClient('https://old.example/api', 't', (async (url: string) => {
      calls.push(url);
      if (url.endsWith('/projects/revisions')) return json(404, { message: 'Project revisions not found.' });
      return json(200, url.includes('archived=true') ? [] : [{ id: 'p1', revision: 3 }]);
    }) as unknown as typeof fetch);
    expect(await older.revisions()).toEqual(new Map([['p1', 3]]));
    // Remembered: the next poll goes straight to the lists.
    await older.revisions();
    expect(calls.filter((u) => u.endsWith('/projects/revisions'))).toHaveLength(1);
  });

  it('asks the server to leave out media this computer has, and fills them in here', async () => {
    const urls: string[] = [];
    const client = new RemoteClient('https://new.example/api', 't', (async (url: string) => {
      urls.push(url);
      return json(200, {
        images: url.includes('omit=')
          ? [{ id: 'i1', mimeType: 'image/png', data: '', sha256: 'h1', omitted: true }]
          : [{ id: 'i1', mimeType: 'image/png', data: 'AAAA' }],
      });
    }) as unknown as typeof fetch);
    const projects = {
      localImageHashes: jest.fn().mockResolvedValue(['h1']),
      fillOmittedImages: jest.fn().mockResolvedValue(true),
    };
    const service = new SyncService(
      {} as Repository<SyncRemoteEntity>,
      {} as Repository<SyncLinkEntity>,
      {} as Repository<Project>,
      projects as unknown as ProjectsService,
      {} as SyncRelay,
      new ConfigService({}),
    );
    const pull = (service as unknown as { pull: (c: RemoteClient, id: string) => Promise<unknown> }).pull.bind(service);
    await pull(client, 'p1');
    expect(urls).toEqual(['https://new.example/api/projects/p1/export-file?omit=h1']);

    // A file gone from here meanwhile: the full version is fetched.
    urls.length = 0;
    projects.fillOmittedImages.mockResolvedValueOnce(false);
    const file = (await pull(client, 'p1')) as { images: Array<{ data: string }> };
    expect(urls).toEqual([
      'https://new.example/api/projects/p1/export-file?omit=h1',
      'https://new.example/api/projects/p1/export-file',
    ]);
    expect(file.images[0].data).toBe('AAAA');
  });
});
