import { Injectable, computed, inject, signal } from '@angular/core';
import { io, type Socket } from 'socket.io-client';
import { REALTIME_NAMESPACE, RT_EVENTS, type MutationBatchEvent, type MutationEvent, type Participant, type PresenceCursor, type PresenceLaser, type PresenceSelection, type RealtimeHandshakeAuth, type RealtimeSession, type SchemaMutation } from '@devdesigner/shared';
import { runtimeConfig } from '../config/runtime-config';
import { LaserService } from './laser.service';
import { ShareSessionService } from '../auth/share-session.service';

/** A remote participant's cursor tagged with their roster color and name. */
export interface RemoteCursor extends PresenceCursor {
   name: string;
   color: string;
}

/** Receives peers' schema changes (the editor's ProjectStore implements it). */
export interface RemoteMutationSink {
   applyRemote(mutation: SchemaMutation): void;
   applyRemoteBatch(mutations: readonly SchemaMutation[]): void;
   /** Changes were missed while the socket was down: re-read the project (PN-5). */
   resync?(): Promise<void> | void;
}

/**
 * Realtime collaboration client (see the plan Part 2). Opens one socket.io
 * connection per open project, mirrors presence (roster, cursors, selections)
 * into signals for the editor to render, and applies server-authoritative schema
 * mutations to the ProjectStore. The socket carries the session cookie (owner) or
 * the share token (guest) so the server authorizes it exactly like a REST call.
 */
@Injectable({ providedIn: 'root' })
export class RealtimeService {
   /** Where peers' schema changes go: the mounted editor's store (see `setMutationSink`). */
   private sink: RemoteMutationSink | null = null;
   private readonly session = inject(ShareSessionService);
   private readonly laser = inject(LaserService);

   private socket: Socket | null = null;
   private currentProjectId: string | null = null;
   /** The newest project revision this tab has seen from the server (perf round 2, PN-5). */
   private lastRevision: number | null = null;
   /** Sessions opened on the current socket: the first is the join, later ones reconnects. */
   private sessionsSeen = 0;

   private readonly _participants = signal<Participant[]>([]);
   private readonly _cursors = signal<Record<string, PresenceCursor>>({});
   private readonly _selections = signal<Record<string, PresenceSelection>>({});
   private readonly _connected = signal(false);
   private readonly _selfId = signal<string | null>(null);

   readonly participants$ = this._participants.asReadonly();
   /** Other participants who are presenting right now. */
   readonly presenters = computed(() => this._participants().filter((p) => p.presenting && p.id !== this._selfId()));
   readonly connected = this._connected.asReadonly();
   /**
    * Someone else is in the room. Presence (cursor, laser, selection) is only sent then;
    * readers in a reactive context re-run when a peer joins, so they can send a fresh state.
    */
   readonly hasPeers = computed(() => this._connected() && this._participants().length > 1);
   readonly selfId$ = this._selfId.asReadonly();

   private readonly byId = computed(() => {
      const map = new Map<string, Participant>();
      for (const p of this._participants()) {
         map.set(p.id, p);
      }
      return map;
   });

   /** Remote cursors resolved with their owner's color/name (self excluded). */
   readonly remoteCursors = computed<RemoteCursor[]>(() => {
      const participants = this.byId();
      const self = this._selfId();
      const out: RemoteCursor[] = [];
      for (const cursor of Object.values(this._cursors())) {
         if (cursor.participantId === self) {
            continue;
         }
         const p = participants.get(cursor.participantId);
         if (p) {
            out.push({ ...cursor, name: p.name, color: p.color });
         }
      }
      return out;
   });

   /** tableId -> colors of other participants currently selecting it. */
   readonly tableHighlights = computed(() => this.highlightsFor('tableIds'));

   connect(projectId: string): void {
      if (this.socket && this.currentProjectId === projectId) {
         return;
      }
      this.disconnect();
      this.currentProjectId = projectId;

      const auth: RealtimeHandshakeAuth = {
         projectId,
         token: this.session.token() ?? undefined,
      };
      const socket = io(`${runtimeConfig.wsBaseUrl}${REALTIME_NAMESPACE}`, {
         withCredentials: true,
         transports: ['websocket'],
         auth: auth as unknown as Record<string, unknown>,
      });

      socket.on('connect', () => {
         this._selfId.set(socket.id ?? null);
         this._connected.set(true);
      });
      socket.on('disconnect', () => {
         this._connected.set(false);
         // The id dies with the socket; a reconnect gets a new one.
         this.session.setClientId(null);
      });
      // The server names this socket; writes carry it so their broadcast skips this tab.
      socket.on(RT_EVENTS.session, (session: RealtimeSession) => {
         this.session.setClientId(typeof session?.clientId === 'string' ? session.clientId : null);
         this.onSessionRevision(typeof session?.revision === 'number' ? session.revision : null);
      });
      socket.on(RT_EVENTS.roster, (participants: Participant[]) => {
         this._participants.set(participants);
         this.pruneStale(participants);
      });
      socket.on(RT_EVENTS.cursor, (cursor: PresenceCursor) => {
         this._cursors.update((m) => ({ ...m, [cursor.participantId]: cursor }));
      });
      // One frame per room tick with every cursor that moved (perf round 2, PS-9).
      socket.on(RT_EVENTS.cursors, (list: PresenceCursor[]) => {
         if (!Array.isArray(list) || !list.length) return;
         this._cursors.update((m) => {
            const next = { ...m };
            for (const cursor of list) next[cursor.participantId] = cursor;
            return next;
         });
      });
      socket.on(RT_EVENTS.selection, (selection: PresenceSelection) => {
         this._selections.update((m) => ({ ...m, [selection.participantId]: selection }));
      });
      socket.on(RT_EVENTS.laser, (sample: PresenceLaser) => {
         if (sample.end) {
            this.laser.release(sample.participantId);
         } else {
            this.laser.add(sample.participantId, sample.x, sample.y);
         }
      });
      // The server never sends a tab its own changes, so everything here is a peer's.
      socket.on(RT_EVENTS.mutation, (event: MutationEvent) => {
         this.noteRevision(event.revision);
         this.sink?.applyRemote(event.mutation);
      });
      socket.on(RT_EVENTS.mutations, (event: MutationBatchEvent) => {
         this.noteRevision(event.revision);
         this.sink?.applyRemoteBatch(event.mutations);
      });

      this.socket = socket;
   }

   /**
    * A reconnect whose revision differs from the newest this tab saw means changes were
    * missed while the socket was down (or this tab's own writes moved it): the editor
    * re-reads the project, which is a cheap 304 when nothing changed (PN-5).
    */
   private onSessionRevision(revision: number | null): void {
      const reconnect = this.sessionsSeen++ > 0;
      if (reconnect && revision !== null && revision !== this.lastRevision) void this.sink?.resync?.();
      this.noteRevision(revision ?? undefined);
   }

   private noteRevision(revision: number | undefined): void {
      if (typeof revision === 'number') this.lastRevision = Math.max(this.lastRevision ?? 0, revision);
   }

   /** The editor hands over its store while mounted (null on teardown). */
   setMutationSink(sink: RemoteMutationSink | null): void {
      this.sink = sink;
   }

   disconnect(): void {
      if (this.socket) {
         this.socket.removeAllListeners();
         this.socket.disconnect();
      }
      this.socket = null;
      this.currentProjectId = null;
      this.lastRevision = null;
      this.sessionsSeen = 0;
      this._participants.set([]);
      this._cursors.set({});
      this._selections.set({});
      this._connected.set(false);
      this._selfId.set(null);
      this.session.setClientId(null);
      this.laser.clear();
   }

   sendCursor(x: number, y: number): void {
      if (!this.hasPeers()) return;
      this.socket?.emit(RT_EVENTS.cursor, { x, y });
   }

   /** Broadcast a laser-pointer sample (world coords); `end` signals release. */
   sendLaser(x: number, y: number, end = false): void {
      if (!this.hasPeers()) return;
      this.socket?.emit(RT_EVENTS.laser, { x, y, end });
   }

   /** Tell the room which slide (and build step) we are presenting; null frame = stopped. */
   sendPresenting(frameId: string | null, step = 0): void {
      this.socket?.emit(RT_EVENTS.present, { frameId, step });
   }

   sendSelection(tableIds: string[], relationshipIds: string[], columnId?: string): void {
      if (!this.hasPeers()) return;
      this.socket?.emit(RT_EVENTS.selection, { tableIds, relationshipIds, columnId });
   }

   private highlightsFor(key: 'tableIds' | 'relationshipIds'): Record<string, string[]> {
      const participants = this.byId();
      const self = this._selfId();
      const result: Record<string, string[]> = {};
      for (const selection of Object.values(this._selections())) {
         if (selection.participantId === self) {
            continue;
         }
         const color = participants.get(selection.participantId)?.color;
         if (!color) {
            continue;
         }
         for (const id of selection[key]) {
            (result[id] ??= []).push(color);
         }
      }
      return result;
   }

   /** Drop cursor/selection entries for participants who have left the room. */
   private pruneStale(participants: Participant[]): void {
      const live = new Set(participants.map((p) => p.id));
      this.laser.pruneRemote(live);
      this._cursors.update((m) => filterByKeys(m, live));
      this._selections.update((m) => filterByKeys(m, live));
   }
}

function filterByKeys<T>(map: Record<string, T>, live: Set<string>): Record<string, T> {
   const out: Record<string, T> = {};
   for (const [id, value] of Object.entries(map)) {
      if (live.has(id)) {
         out[id] = value;
      }
   }
   return out;
}
