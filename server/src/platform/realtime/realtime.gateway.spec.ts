import type { INestApplication } from '@nestjs/common';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { Test } from '@nestjs/testing';
import {
  REALTIME_NAMESPACE,
  RT_EVENTS,
  type MutationEvent,
  type RealtimeSession,
} from '@devdesigner/shared';
import type { Request } from 'express';
import type { AddressInfo } from 'node:net';
// socket.io-client is a client-workspace dependency hoisted to the root node_modules.
import { io, type Socket as ClientSocket } from 'socket.io-client';
import { AccessService } from '../../collaboration/access/access.service';
import { AuthService } from '../../identity/auth/auth.service';
import { ApiTokenService } from '../../identity/auth/api-token.service';
import { originClientIdOf } from '../http/caller';
import { RealtimeGateway } from './realtime.gateway';
import { RealtimePublisher } from './realtime.publisher';
import { CURSOR_TICK_MS } from './realtime-limits';

/**
 * End-to-end gateway tests over a real socket.io server on an ephemeral port.
 * Access and auth are mocked; everything socket-side (rooms, relays, broadcasts)
 * is the real thing.
 */
describe('RealtimeGateway', () => {
  let app: INestApplication;
  let url: string;
  let publisher: RealtimePublisher;
  const access = { resolveProjectAccess: jest.fn() };
  const auth = {
    verifySession: jest.fn((_cookie?: string): { id: string; email: null } | null => null),
    me: jest.fn(),
  };
  const apiTokens = {
    verify: jest.fn(async (raw: string) =>
      raw === 'dd_good' ? { id: 'token-user', email: null } : null,
    ),
  };
  /** The server-assigned client id each connected socket received. */
  const sessionIds = new Map<ClientSocket, string>();
  const open: ClientSocket[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        RealtimeGateway,
        RealtimePublisher,
        { provide: AccessService, useValue: access },
        { provide: AuthService, useValue: auth },
        { provide: ApiTokenService, useValue: apiTokens },
        { provide: ConfigService, useValue: new ConfigService({}) },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useWebSocketAdapter(new IoAdapter(app));
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    url = `http://127.0.0.1:${port}${REALTIME_NAMESPACE}`;
    publisher = app.get(RealtimePublisher);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    access.resolveProjectAccess.mockReset().mockResolvedValue('EDIT');
    auth.verifySession.mockReset().mockReturnValue(null);
  });

  afterEach(() => {
    while (open.length) open.pop()?.disconnect();
  });

  /** Connect and wait until the roster arrives (the socket is in its room by then). */
  function connect(
    auth: Record<string, unknown>,
    opts: { origin?: string } = {},
  ): Promise<ClientSocket> {
    const socket = io(url, {
      transports: ['websocket'],
      auth,
      forceNew: true,
      reconnection: false,
      extraHeaders: {
        origin: opts.origin ?? 'http://localhost:4242',
        // Guests are identified by the httpOnly cookie only (security round 2, AZ-8).
        ...(typeof auth.guestId === 'string' ? { cookie: `dd_guest=${auth.guestId}` } : {}),
      },
    });
    open.push(socket);
    socket.once(RT_EVENTS.session, (session: RealtimeSession) =>
      sessionIds.set(socket, session.clientId),
    );
    return new Promise((resolve, reject) => {
      socket.once(RT_EVENTS.roster, () => resolve(socket));
      socket.once('connect_error', reject);
      socket.once('disconnect', () => reject(new Error('disconnected')));
    });
  }

  function collect<T>(socket: ClientSocket, event: string): T[] {
    const seen: T[] = [];
    socket.on(event, (payload: T) => seen.push(payload));
    return seen;
  }

  const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));

  const GUEST_A = 'guest-a-0123456789';
  const GUEST_B = 'guest-b-0123456789';

  /** The X-Client-Id a REST write is credited with (what the ClientId decorator injects). */
  function writeOrigin(headers: Record<string, string>, userId?: string): string | null {
    return originClientIdOf({
      headers,
      user: userId ? { id: userId } : null,
    } as unknown as Request);
  }

  describe('server-assigned client ids (L-1)', () => {
    it('sends each socket its own unguessable id and ignores a handshake one', async () => {
      const a = await connect({ projectId: 'p1', clientId: 'chosen-by-client', guestId: GUEST_A });
      const b = await connect({ projectId: 'p1', guestId: GUEST_A });
      const idA = sessionIds.get(a);
      const idB = sessionIds.get(b);
      expect(idA).toMatch(/^[A-Za-z0-9_-]{32}$/);
      expect(idB).toMatch(/^[A-Za-z0-9_-]{32}$/);
      expect(idA).not.toBe(idB);
      expect(idA).not.toBe('chosen-by-client');
    });

    it('does not echo a mutation to the tab that made it', async () => {
      const origin = await connect({ projectId: 'p1', guestId: GUEST_A });
      const peer = await connect({ projectId: 'p1', guestId: GUEST_B });
      const atOrigin = collect<MutationEvent>(origin, RT_EVENTS.mutation);
      const atPeer = collect<MutationEvent>(peer, RT_EVENTS.mutation);

      const clientId = writeOrigin({
        'x-client-id': sessionIds.get(origin)!,
        'x-guest-id': GUEST_A,
      });
      expect(clientId).toBe(sessionIds.get(origin));
      publisher.emit('p1', { kind: 'element.deleted', elementId: 'e1' }, clientId);
      await settle();

      expect(atOrigin).toHaveLength(0);
      expect(atPeer).toHaveLength(1);
      // Peers never learn each other's client ids.
      expect(atPeer[0].originClientId).toBeNull();
    });

    it('ignores the id of another principal, so the victim still receives the change', async () => {
      const victim = await connect({ projectId: 'p1', guestId: GUEST_A });
      const attacker = await connect({ projectId: 'p1', guestId: GUEST_B });
      const atVictim = collect<MutationEvent>(victim, RT_EVENTS.mutation);
      const atAttacker = collect<MutationEvent>(attacker, RT_EVENTS.mutation);

      // The attacker writes with the victim's id under their own guest identity.
      const clientId = writeOrigin({
        'x-client-id': sessionIds.get(victim)!,
        'x-guest-id': GUEST_B,
      });
      expect(clientId).toBeNull();
      publisher.emit('p1', { kind: 'element.deleted', elementId: 'e1' }, clientId);
      await settle();

      expect(atVictim).toHaveLength(1);
      expect(atAttacker).toHaveLength(1);
    });

    it('binds a signed-in socket to the account, not the shared link', async () => {
      auth.verifySession.mockReturnValue({ id: 'user-1', email: null });
      const owner = await connect({ projectId: 'p1', token: 'link' });
      auth.verifySession.mockReturnValue(null);

      const id = sessionIds.get(owner)!;
      expect(writeOrigin({ 'x-client-id': id }, 'user-1')).toBe(id);
      expect(writeOrigin({ 'x-client-id': id }, 'user-2')).toBeNull();
      // Holding the same share link is not enough to claim a signed-in tab's id.
      expect(writeOrigin({ 'x-client-id': id, 'x-share-token': 'link' })).toBeNull();
    });

    it('ignores unknown, missing, other-project and stale ids', async () => {
      const elsewhere = await connect({ projectId: 'p9', guestId: GUEST_A });
      const here = await connect({ projectId: 'p1', guestId: GUEST_B });
      const atHere = collect<MutationEvent>(here, RT_EVENTS.mutation);
      const atElsewhere = collect<MutationEvent>(elsewhere, RT_EVENTS.mutation);

      expect(writeOrigin({ 'x-client-id': 'made-up', 'x-guest-id': GUEST_B })).toBeNull();
      expect(writeOrigin({ 'x-guest-id': GUEST_B })).toBeNull();
      // A valid id of a socket in another project does not exclude anyone here.
      const foreign = writeOrigin({
        'x-client-id': sessionIds.get(elsewhere)!,
        'x-guest-id': GUEST_A,
      });
      expect(foreign).toBe(sessionIds.get(elsewhere));
      publisher.emit('p1', { kind: 'element.deleted', elementId: 'e1' }, foreign);
      await settle();
      expect(atHere).toHaveLength(1);
      expect(atElsewhere).toHaveLength(0);

      // Once the socket is gone its id is no longer honored.
      const id = sessionIds.get(here)!;
      here.disconnect();
      await settle();
      expect(writeOrigin({ 'x-client-id': id, 'x-guest-id': GUEST_B })).toBeNull();
    });
  });

  it('tells each socket the project revision it joined at (perf round 2, PN-5)', async () => {
    const socket = io(url, {
      transports: ['websocket'],
      auth: { projectId: 'p-rev' },
      forceNew: true,
      reconnection: false,
      extraHeaders: { origin: 'http://localhost:4242' },
    });
    open.push(socket);
    const session = await new Promise<RealtimeSession>((resolve) => socket.once(RT_EVENTS.session, resolve));
    expect(typeof session.revision).toBe('number');
  });

  it('coalesces a burst of joins into at most one more roster per room (security round 2, DS-8)', async () => {
    const first = await connect({ projectId: 'p-roster' });
    await settle(300); // let the first join's window close
    const rosters = collect<unknown[]>(first, RT_EVENTS.roster);
    await Promise.all([1, 2, 3, 4].map(() => connect({ projectId: 'p-roster' })));
    await settle(400);
    // One immediate roster for the first arrival, one trailing one for the rest.
    expect(rosters.length).toBeLessThanOrEqual(2);
    expect(rosters.at(-1)).toHaveLength(5);
  });

  it('broadcasts to everyone when the change has no origin tab (MCP, server)', async () => {
    const a = await connect({ projectId: 'p1' });
    const seen = collect(a, RT_EVENTS.mutations);
    publisher.emitMany(
      'p1',
      [
        { kind: 'element.deleted', elementId: 'e1' },
        { kind: 'element.deleted', elementId: 'e2' },
      ],
      null,
    );
    await settle();
    expect(seen).toHaveLength(1);
  });

  it('reports live rooms to the admin snapshot as counts only', async () => {
    access.resolveProjectAccess.mockResolvedValueOnce('EDIT').mockResolvedValueOnce('VIEW');
    const presenter = await connect({ projectId: 'snap' });
    await connect({ projectId: 'snap', token: 'view-link' });
    presenter.emit(RT_EVENTS.present, { frameId: 'frame-1', step: 0 });
    await settle();
    const room = app
      .get(RealtimeGateway)
      .snapshot()
      .find((r) => r.projectId === 'snap');
    expect(room).toEqual({
      projectId: 'snap',
      participants: 2,
      editors: 1,
      viewers: 1,
      presenters: 1,
    });
  });

  it('refuses a socket without access', async () => {
    access.resolveProjectAccess.mockRejectedValue(new ForbiddenException());
    await expect(connect({ projectId: 'p1' })).rejects.toThrow();
  });

  describe('origin check', () => {
    it('refuses a handshake from a foreign origin', async () => {
      await expect(
        connect({ projectId: 'p1' }, { origin: 'https://evil.example.com' }),
      ).rejects.toThrow();
    });

    it('refuses a handshake with no origin (nothing outside the browser uses sockets)', async () => {
      await expect(connect({ projectId: 'p1' }, { origin: '' })).rejects.toThrow();
    });
  });

  describe('access revocation (M-2)', () => {
    function disconnected(socket: ClientSocket): Promise<void> {
      return new Promise((resolve) =>
        socket.connected ? socket.once('disconnect', () => resolve()) : resolve(),
      );
    }

    it('drops only the sockets that joined with a revoked token', async () => {
      const revoked = await connect({ projectId: 'p1', token: 'link-a' });
      const kept = await connect({ projectId: 'p1', token: 'link-b' });
      access.resolveProjectAccess.mockImplementation(async (_p: string, _u: unknown, t: string) => {
        if (t === 'link-a') throw new ForbiddenException();
        return 'EDIT';
      });
      const gone = disconnected(revoked);
      publisher.accessRevoked('p1', 'link-a');
      await gone;
      await settle();
      expect(revoked.connected).toBe(false);
      expect(kept.connected).toBe(true);
    });

    it('drops everyone when the project is deleted', async () => {
      const a = await connect({ projectId: 'p2' });
      const b = await connect({ projectId: 'p2' });
      const other = await connect({ projectId: 'p3' });
      access.resolveProjectAccess.mockImplementation(async (p: string) => {
        if (p === 'p2') throw new NotFoundException();
        return 'EDIT';
      });
      const gone = Promise.all([disconnected(a), disconnected(b)]);
      publisher.accessRevoked('p2');
      await gone;
      expect(other.connected).toBe(true);
    });

    it('keeps the socket when the re-check fails for another reason', async () => {
      const a = await connect({ projectId: 'p1', token: 't' });
      access.resolveProjectAccess.mockRejectedValue(new Error('database is locked'));
      publisher.accessRevoked('p1', 't');
      await settle();
      expect(a.connected).toBe(true);
    });
  });

  describe('relay validation and rate limits (M-3)', () => {
    it('drops malformed payloads', async () => {
      const sender = await connect({ projectId: 'p1' });
      const peer = await connect({ projectId: 'p1' });
      const selections = collect(peer, RT_EVENTS.selection);
      const cursors = collect(peer, RT_EVENTS.cursors);
      sender.emit(RT_EVENTS.selection, { tableIds: [{ evil: true }], relationshipIds: [] });
      sender.emit(RT_EVENTS.selection, { tableIds: Array(501).fill('t'), relationshipIds: [] });
      sender.emit(RT_EVENTS.selection, { tableIds: ['x'.repeat(65)], relationshipIds: [] });
      sender.emit(RT_EVENTS.cursor, { x: 'NaN', y: 1 });
      sender.emit(RT_EVENTS.cursor, { x: Infinity, y: 1 });
      await settle();
      await new Promise((r) => setTimeout(r, CURSOR_TICK_MS * 2));
      expect(selections).toHaveLength(0);
      expect(cursors).toHaveLength(0);
    });

    it('sends a cursor flood as a few per-room frames holding the latest position (PS-9)', async () => {
      const sender = await connect({ projectId: 'p1' });
      const peer = await connect({ projectId: 'p1' });
      const frames = collect<Array<{ participantId: string; x: number }>>(peer, RT_EVENTS.cursors);
      for (let i = 0; i < 500; i++) sender.emit(RT_EVENTS.cursor, { x: i, y: i });
      // Wait until a frame holds the last position the server accepted (it stops moving).
      let last = -1;
      for (let tries = 0; tries < 40; tries++) {
        await new Promise((r) => setTimeout(r, CURSOR_TICK_MS * 2));
        const x = frames.at(-1)?.[0]?.x ?? -1;
        if (x === last && x >= 0) break;
        last = x;
      }
      expect(frames.length).toBeGreaterThan(0);
      // One frame per tick, not one per sample (and the per-socket bucket still caps samples).
      expect(frames.length).toBeLessThan(40);
      for (const frame of frames) expect(frame).toHaveLength(1);
    });

    it('puts every moving cursor in a room into one frame', async () => {
      const a = await connect({ projectId: 'p1' });
      const b = await connect({ projectId: 'p1' });
      const watcher = await connect({ projectId: 'p1' });
      const frames = collect<Array<{ participantId: string }>>(watcher, RT_EVENTS.cursors);
      a.emit(RT_EVENTS.cursor, { x: 1, y: 1 });
      b.emit(RT_EVENTS.cursor, { x: 2, y: 2 });
      await new Promise((r) => setTimeout(r, CURSOR_TICK_MS * 4));
      const seen = new Set(frames.flat().map((c) => c.participantId));
      expect(seen.size).toBe(2);
      expect(frames.length).toBeLessThanOrEqual(2);
    });

    it('coalesces a selection burst and still delivers the latest one', async () => {
      const sender = await connect({ projectId: 'p1' });
      const peer = await connect({ projectId: 'p1' });
      const selections = collect<{ tableIds: string[] }>(peer, RT_EVENTS.selection);
      for (let i = 0; i < 50; i++) {
        sender.emit(RT_EVENTS.selection, { tableIds: [`t${i}`], relationshipIds: [] });
      }
      await settle(500);
      expect(selections.length).toBeLessThan(20);
      expect(selections[selections.length - 1].tableIds).toEqual(['t49']);
    });

    it('refuses messages over the size limit', async () => {
      const sender = await connect({ projectId: 'p1' });
      const gone = new Promise<void>((resolve) => sender.once('disconnect', () => resolve()));
      sender.emit(RT_EVENTS.selection, { tableIds: ['x'.repeat(70_000)], relationshipIds: [] });
      await gone;
      expect(sender.connected).toBe(false);
    });
  });

  describe('API-token sockets (desktop sync relay)', () => {
    function connectRaw(headers: Record<string, string>): Promise<ClientSocket> {
      const socket = io(url, {
        transports: ['websocket'],
        auth: { projectId: 'p-token' },
        forceNew: true,
        reconnection: false,
        extraHeaders: headers,
      });
      open.push(socket);
      return new Promise((resolve, reject) => {
        socket.once(RT_EVENTS.roster, () => resolve(socket));
        socket.once('connect_error', reject);
        socket.once('disconnect', () => reject(new Error('disconnected')));
      });
    }

    it('accepts a non-browser socket with a valid API token, as that user', async () => {
      await connectRaw({ authorization: 'Bearer dd_good' });
      expect(access.resolveProjectAccess).toHaveBeenCalledWith('p-token', 'token-user', null);
    });

    it('does not treat a bad token as its user (access is resolved anonymously)', async () => {
      access.resolveProjectAccess.mockRejectedValue(new Error('no access'));
      await expect(connectRaw({ authorization: 'Bearer dd_bad' })).rejects.toThrow();
      expect(access.resolveProjectAccess).not.toHaveBeenCalledWith('p-token', 'token-user', null);
    });

    it('refuses a non-browser socket with neither Origin nor a token at the handshake', async () => {
      await expect(connectRaw({})).rejects.toThrow();
      expect(access.resolveProjectAccess).not.toHaveBeenCalled();
    });
  });
});
