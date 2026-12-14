import type { SlideTheme } from '@devdesigner/shared';
/**
 * Characterization specs for the CURRENT ProjectStore (cleanliness pass 0.8). They pin today's
 * behavior so the store split (pass 3.3) and the perf work can be checked against it. Only the
 * HTTP-boundary services and MatSnackBar are mocked.
 */
import { effect } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { patchState, watchState } from '@ngrx/signals';
import { unprotected } from '@ngrx/signals/testing';
import type {
   CanvasElementModel,
   ColumnModel,
   IndexModel,
   LifelineModel,
   ProjectExportFile,
   RelationshipModel,
   SchemaModel,
   SchemaMutation,
   SequenceDiagramModel,
   SequenceMessageModel,
   TableModel,
} from '@devdesigner/shared';
import { type Observable, Subject, of, throwError } from 'rxjs';
import { ColumnsApiService } from '../../../../shared/services/columns-api.service';
import { ElementsApiService } from '../../services/elements-api.service';
import { IndexesApiService } from '../../services/indexes-api.service';
import { ProjectsApiService } from '../../../../shared/services/projects-api.service';
import { RelationshipsApiService } from '../../../../shared/services/relationships-api.service';
import { SequenceApiService } from '../../services/sequence-api.service';
import { ShareLinksApiService } from '../../services/share-links-api.service';
import { ShareSessionService } from '../../../../core/auth/share-session.service';
import { TablesApiService } from '../../../../shared/services/tables-api.service';
import { ProjectStore } from './project.store';
import { GraphCacheService } from '../../../../core/cache/graph-cache.service';
import { MAX_UNDO_STEPS } from './features/project-history.feature';

// ---- factories ---------------------------------------------------------------------------------

const column = (id: string, overrides: Partial<ColumnModel> = {}): ColumnModel => ({
   id,
   name: id,
   dataType: { name: 'INT' },
   isPrimaryKey: false,
   isNullable: true,
   isUnique: false,
   isAutoIncrement: false,
   ...overrides,
});

const table = (id: string, overrides: Partial<TableModel> = {}): TableModel => ({
   id,
   name: id,
   columns: [],
   x: 0,
   y: 0,
   ...overrides,
});

const element = (id: string, overrides: Partial<CanvasElementModel> = {}): CanvasElementModel => ({
   id,
   type: 'rectangle' as CanvasElementModel['type'],
   x: 0,
   y: 0,
   width: 100,
   height: 50,
   angle: 0,
   strokeColor: '#000000',
   fillStyle: 'none' as CanvasElementModel['fillStyle'],
   strokeWidth: 2,
   strokeStyle: 'solid' as CanvasElementModel['strokeStyle'],
   opacity: 100,
   zIndex: 0,
   ...overrides,
});

const relationship = (id: string, sourceColumnId: string, targetColumnId: string): RelationshipModel => ({
   id,
   sourceColumnId,
   targetColumnId,
   type: 'ONE_TO_MANY' as RelationshipModel['type'],
});

const diagram = (id: string, overrides: Partial<SequenceDiagramModel> = {}): SequenceDiagramModel =>
   ({
      id,
      lifelineSpacing: 200,
      rowSpacing: 60,
      headerHeight: 40,
      originY: 0,
      zIndex: 0,
      ...overrides,
   }) as SequenceDiagramModel;

const lifeline = (id: string, diagramId: string, overrides: Partial<LifelineModel> = {}): LifelineModel => ({
   id,
   diagramId,
   label: id,
   x: 0,
   width: 120,
   order: 0,
   ...overrides,
});

const message = (id: string, diagramId: string, from: string, to: string, y = 0): SequenceMessageModel => ({
   id,
   diagramId,
   fromLifelineId: from,
   toLifelineId: to,
   y,
   style: 'solid',
   direction: 'forward',
   arrowhead: 'arrow',
});

const schema = (overrides: Partial<SchemaModel> = {}): SchemaModel => ({
   tables: [],
   relationships: [],
   notes: [],
   elements: [],
   sequenceDiagrams: [],
   lifelines: [],
   sequenceMessages: [],
   viewport: { x: 0, y: 0, zoom: 1 },
   ...overrides,
});

// ---- harness -----------------------------------------------------------------------------------

function createStore(start: Partial<SchemaModel> = {}) {
   const api = {
      projects: {
         batch: jest.fn(() => of({})),
         batchKeepalive: jest.fn(() => Promise.resolve(null)),
         importInto: jest.fn(),
         // Answers like the server: the file's rows, under their own ids, as creations.
         insertContent: jest.fn((_id: string, { file }: { file: ProjectExportFile }) =>
            of({
               mutations: [
                  ...file.schema.tables.map((table) => ({ kind: 'table.created', table })),
                  ...file.schema.relationships.map((relationship) => ({ kind: 'relationship.created', relationship })),
                  ...file.schema.sequenceDiagrams.map((diagram) => ({ kind: 'sequenceDiagram.created', diagram })),
                  ...file.schema.lifelines.map((lifeline) => ({ kind: 'lifeline.created', lifeline })),
                  ...file.schema.sequenceMessages.map((message) => ({ kind: 'message.created', message })),
               ],
            })
         ),
         updateHome: jest.fn(() => of({})),
         updateThemes: jest.fn(() => of({})),
         patchThemes: jest.fn(() => of(undefined)),
         updateViewport: jest.fn(() => of(undefined)),
         getGraph: jest.fn(),
      },
      tables: {
         remove: jest.fn((): Observable<unknown> => of(undefined)),
         update: jest.fn(() => of({})),
         create: jest.fn((_projectId: string, body: object): Observable<unknown> => of({ ...body, columns: [] })),
      },
      columns: {
         remove: jest.fn((): Observable<unknown> => of(undefined)),
         create: jest.fn((_tableId: string, body: object): Observable<unknown> => of(body)),
      },
      relationships: {
         create: jest.fn((_projectId: string, body: object): Observable<unknown> => of(body)),
         update: jest.fn((id: string, body: object): Observable<unknown> => of({ id, ...body })),
         remove: jest.fn((): Observable<unknown> => of(undefined)),
      },
      indexes: {
         create: jest.fn((_tableId: string, body: object): Observable<unknown> => of(body)),
         remove: jest.fn((): Observable<unknown> => of(undefined)),
      },
      elements: {
         create: jest.fn((_projectId: string, body: CanvasElementModel) => of(body)),
         remove: jest.fn((): Observable<unknown> => of(undefined)),
         update: jest.fn(() => of({})),
      },
      sequence: {
         deleteDiagram: jest.fn((): Observable<unknown> => of(undefined)),
         deleteLifeline: jest.fn((): Observable<unknown> => of(undefined)),
         deleteMessage: jest.fn((): Observable<unknown> => of(undefined)),
      },
      snackBar: { open: jest.fn(() => ({ onAction: () => new Subject<void>() })) },
      graphCache: {
         read: jest.fn(async (): Promise<unknown> => null),
         write: jest.fn(async () => undefined),
         remove: jest.fn(async () => undefined),
      },
   };
   TestBed.configureTestingModule({
      providers: [
         { provide: ProjectsApiService, useValue: api.projects },
         { provide: TablesApiService, useValue: api.tables },
         { provide: ColumnsApiService, useValue: api.columns },
         { provide: IndexesApiService, useValue: api.indexes },
         { provide: RelationshipsApiService, useValue: api.relationships },
         { provide: ElementsApiService, useValue: api.elements },
         { provide: SequenceApiService, useValue: api.sequence },
         { provide: ShareLinksApiService, useValue: {} },
         { provide: ShareSessionService, useValue: { setToken: jest.fn() } },
         { provide: MatSnackBar, useValue: api.snackBar },
         { provide: GraphCacheService, useValue: api.graphCache },
      ],
   });
   const store = TestBed.inject(ProjectStore);
   patchState(unprotected(store), { projectId: 'p1', accessMode: 'OWNER', schema: schema(start) });
   return { store, api };
}

/** Let queued promise chains (enqueue -> runSave -> rollback) settle. */
const settle = async (): Promise<void> => {
   for (let i = 0; i < 10; i++) await Promise.resolve();
};

// ---- applyRemote -------------------------------------------------------------------------------

describe('ProjectStore.applyRemote', () => {
   const c1 = column('c1');
   const c2 = column('c2');
   const c3 = column('c3');
   const idx1: IndexModel = { id: 'i1', name: 'i1', columnIds: ['c1'], isUnique: false };
   const idx2: IndexModel = { id: 'i2', name: 'i2', columnIds: ['c2'], isUnique: true };

   const base = (): Partial<SchemaModel> => ({
      tables: [table('t1', { columns: [c1, c2], indexes: [idx1, idx2] }), table('t2', { columns: [c3] })],
      relationships: [relationship('r1', 'c1', 'c3'), relationship('r2', 'c2', 'c3')],
      elements: [
         element('e1', { zIndex: 0, startBinding: { targetKind: 'table', targetId: 't1' } }),
         element('e2', { zIndex: 1, endBinding: { targetKind: 'element', targetId: 'e1' } }),
      ],
      sequenceDiagrams: [diagram('d1'), diagram('d2')],
      lifelines: [lifeline('l1', 'd1'), lifeline('l2', 'd1'), lifeline('l3', 'd2')],
      sequenceMessages: [message('m1', 'd1', 'l1', 'l2'), message('m2', 'd2', 'l3', 'l3')],
   });

   type Case = [SchemaMutation['kind'], SchemaMutation, (s: SchemaModel) => void];
   const cases: Case[] = [
      [
         'table.created',
         { kind: 'table.created', table: table('t3') },
         (s) => expect(s.tables.map((t) => t.id)).toEqual(['t1', 't2', 't3']),
      ],
      [
         'table.updated',
         { kind: 'table.updated', table: table('t1', { name: 'renamed' }) },
         (s) => expect(s.tables[0]).toEqual(table('t1', { name: 'renamed' })),
      ],
      [
         'table.moved',
         { kind: 'table.moved', tableId: 't2', x: 10, y: 20 },
         (s) => expect(s.tables[1]).toMatchObject({ x: 10, y: 20, columns: [c3] }),
      ],
      [
         'table.deleted',
         { kind: 'table.deleted', tableId: 't1' },
         (s) => {
            expect(s.tables.map((t) => t.id)).toEqual(['t2']);
            // Relationships on its columns cascade; arrows bound to it fall back to their points.
            expect(s.relationships).toEqual([]);
            expect(s.elements[0].startBinding).toBeUndefined();
            expect(s.elements[1].endBinding).toEqual({ targetKind: 'element', targetId: 'e1' });
         },
      ],
      [
         'column.created',
         { kind: 'column.created', tableId: 't2', column: column('c4') },
         (s) => expect(s.tables[1].columns.map((c) => c.id)).toEqual(['c3', 'c4']),
      ],
      [
         'column.updated',
         { kind: 'column.updated', tableId: 't1', column: column('c2', { name: 'two' }) },
         (s) => expect(s.tables[0].columns[1].name).toBe('two'),
      ],
      [
         'column.deleted',
         { kind: 'column.deleted', tableId: 't1', columnId: 'c1' },
         (s) => {
            expect(s.tables[0].columns.map((c) => c.id)).toEqual(['c2']);
            expect(s.relationships.map((r) => r.id)).toEqual(['r2']);
         },
      ],
      [
         'column.reordered',
         { kind: 'column.reordered', tableId: 't1', orderedColumnIds: ['c2', 'missing', 'c1'] },
         (s) => expect(s.tables[0].columns.map((c) => c.id)).toEqual(['c2', 'c1']),
      ],
      [
         'index.created',
         { kind: 'index.created', tableId: 't2', index: { id: 'i3', name: 'i3', columnIds: ['c3'], isUnique: false } },
         (s) => expect(s.tables[1].indexes?.map((i) => i.id)).toEqual(['i3']),
      ],
      [
         'index.updated',
         { kind: 'index.updated', tableId: 't1', index: { ...idx1, name: 'renamed' } },
         (s) => expect(s.tables[0].indexes?.[0].name).toBe('renamed'),
      ],
      [
         'index.deleted',
         { kind: 'index.deleted', tableId: 't1', indexId: 'i1' },
         (s) => expect(s.tables[0].indexes?.map((i) => i.id)).toEqual(['i2']),
      ],
      [
         'index.reordered',
         { kind: 'index.reordered', tableId: 't1', orderedIndexIds: ['i2', 'i1'] },
         (s) => expect(s.tables[0].indexes?.map((i) => i.id)).toEqual(['i2', 'i1']),
      ],
      [
         'relationship.created',
         { kind: 'relationship.created', relationship: relationship('r3', 'c3', 'c1') },
         (s) => expect(s.relationships.map((r) => r.id)).toEqual(['r1', 'r2', 'r3']),
      ],
      [
         'relationship.updated',
         { kind: 'relationship.updated', relationship: { ...relationship('r1', 'c1', 'c3'), autoRoute: false } },
         (s) => expect(s.relationships[0].autoRoute).toBe(false),
      ],
      [
         'relationship.deleted',
         { kind: 'relationship.deleted', relationshipId: 'r1' },
         (s) => expect(s.relationships.map((r) => r.id)).toEqual(['r2']),
      ],
      [
         'element.created',
         { kind: 'element.created', element: element('e3') },
         (s) => expect(s.elements.map((e) => e.id)).toEqual(['e1', 'e2', 'e3']),
      ],
      [
         'element.updated',
         { kind: 'element.updated', element: element('e2', { text: 'hi' }) },
         (s) => expect(s.elements[1]).toEqual(element('e2', { text: 'hi' })),
      ],
      [
         'element.moved',
         { kind: 'element.moved', elementId: 'e1', x: 5, points: [{ x: 1, y: 2 }] },
         (s) => expect(s.elements[0]).toMatchObject({ x: 5, y: 0, points: [{ x: 1, y: 2 }] }),
      ],
      [
         'element.deleted',
         { kind: 'element.deleted', elementId: 'e1' },
         (s) => {
            expect(s.elements.map((e) => e.id)).toEqual(['e2']);
            expect(s.elements[0].endBinding).toBeUndefined();
         },
      ],
      [
         'element.reordered',
         { kind: 'element.reordered', orderedElementIds: ['e2'] },
         (s) => {
            // Named elements take their index as zIndex; unnamed ones keep theirs, at the end.
            expect(s.elements.map((e) => [e.id, e.zIndex])).toEqual([
               ['e2', 0],
               ['e1', 0],
            ]);
         },
      ],
      [
         'sequenceDiagram.created',
         { kind: 'sequenceDiagram.created', diagram: diagram('d3') },
         (s) => expect(s.sequenceDiagrams.map((d) => d.id)).toEqual(['d1', 'd2', 'd3']),
      ],
      [
         'sequenceDiagram.updated',
         { kind: 'sequenceDiagram.updated', diagram: diagram('d1', { rowSpacing: 99 }) },
         (s) => expect(s.sequenceDiagrams[0].rowSpacing).toBe(99),
      ],
      [
         'sequenceDiagram.deleted',
         { kind: 'sequenceDiagram.deleted', diagramId: 'd1' },
         (s) => {
            expect(s.sequenceDiagrams.map((d) => d.id)).toEqual(['d2']);
            expect(s.lifelines.map((l) => l.id)).toEqual(['l3']);
            expect(s.sequenceMessages.map((m) => m.id)).toEqual(['m2']);
         },
      ],
      [
         'lifeline.created',
         { kind: 'lifeline.created', lifeline: lifeline('l4', 'd2') },
         (s) => expect(s.lifelines.map((l) => l.id)).toEqual(['l1', 'l2', 'l3', 'l4']),
      ],
      [
         'lifeline.updated',
         { kind: 'lifeline.updated', lifeline: lifeline('l1', 'd1', { label: 'Client' }) },
         (s) => expect(s.lifelines[0].label).toBe('Client'),
      ],
      [
         'lifeline.moved',
         { kind: 'lifeline.moved', lifelineId: 'l2', x: 300 },
         (s) => expect(s.lifelines[1].x).toBe(300),
      ],
      [
         'lifeline.deleted',
         { kind: 'lifeline.deleted', lifelineId: 'l2' },
         (s) => {
            expect(s.lifelines.map((l) => l.id)).toEqual(['l1', 'l3']);
            expect(s.sequenceMessages.map((m) => m.id)).toEqual(['m2']);
         },
      ],
      [
         'message.created',
         { kind: 'message.created', message: message('m3', 'd1', 'l2', 'l1') },
         (s) => expect(s.sequenceMessages.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']),
      ],
      [
         'message.updated',
         { kind: 'message.updated', message: { ...message('m1', 'd1', 'l1', 'l2'), label: 'GET' } },
         (s) => expect(s.sequenceMessages[0].label).toBe('GET'),
      ],
      [
         'message.moved',
         { kind: 'message.moved', messageId: 'm1', y: 120 },
         (s) => expect(s.sequenceMessages[0].y).toBe(120),
      ],
      [
         'message.deleted',
         { kind: 'message.deleted', messageId: 'm1' },
         (s) => expect(s.sequenceMessages.map((m) => m.id)).toEqual(['m2']),
      ],
      [
         'home.updated',
         { kind: 'home.updated', home: { x: 1, y: 2, zoom: 3 } },
         (s) => expect(s.home).toEqual({ x: 1, y: 2, zoom: 3 }),
      ],
      ['themes.updated', { kind: 'themes.updated', themes: [] }, (s) => expect(s.themes).toEqual([])],
   ];

   it('has a case for every mutation kind', () => {
      // 33 kinds in shared/src/realtime SchemaMutation; update this when a kind is added.
      expect(new Set(cases.map(([kind]) => kind)).size).toBe(33);
   });

   it.each(cases)('%s', (_kind, mutation, check) => {
      const { store, api } = createStore(base());
      store.applyRemote(mutation);
      // home and themes live in their own state slots (perf P1.1); read them back as schema fields.
      check({ ...store.schema()!, home: store.home(), themes: store.customThemes() });
      // Remote changes are already persisted: no request is ever sent.
      expect(api.projects.batch).not.toHaveBeenCalled();
      expect(api.elements.create).not.toHaveBeenCalled();
   });

   it.each<[string, SchemaMutation, boolean]>([
      ['table.created', { kind: 'table.created', table: table('t1', { name: 'dup' }) }, true],
      ['column.created', { kind: 'column.created', tableId: 't1', column: column('c1', { name: 'dup' }) }, false],
      ['index.created', { kind: 'index.created', tableId: 't1', index: { ...idx1, name: 'dup' } }, false],
      ['relationship.created', { kind: 'relationship.created', relationship: relationship('r1', 'x', 'y') }, true],
      ['element.created', { kind: 'element.created', element: element('e1', { x: 999 }) }, true],
      ['sequenceDiagram.created', { kind: 'sequenceDiagram.created', diagram: diagram('d1', { zIndex: 9 }) }, true],
      ['lifeline.created', { kind: 'lifeline.created', lifeline: lifeline('l1', 'd1', { label: 'dup' }) }, true],
      ['message.created', { kind: 'message.created', message: message('m1', 'd2', 'l3', 'l3', 500) }, true],
   ])('ignores a duplicate %s (echo of a local create)', (_kind, mutation, keepsReference) => {
      const { store } = createStore(base());
      const before = store.schema();
      store.applyRemote(mutation);
      expect(store.schema()).toEqual(before);
      // Current behavior: column/index duplicates go through mapTable, which always replaces the
      // schema object (an extra derived recompute; a candidate for perf phase 1).
      if (keepsReference) expect(store.schema()).toBe(before);
      else expect(store.schema()).not.toBe(before);
   });

   it('ignores updates for rows that do not exist', () => {
      const { store } = createStore(base());
      store.applyRemote({ kind: 'element.updated', element: element('ghost') });
      expect(store.schema()!.elements.map((e) => e.id)).toEqual(['e1', 'e2']);
   });

   it('is a no-op before a schema is loaded', () => {
      const { store } = createStore();
      patchState(unprotected(store), { schema: null });
      store.applyRemote({ kind: 'table.created', table: table('t1') });
      expect(store.schema()).toBeNull();
   });

   it('applyRemoteBatch writes the schema once for many mutations', () => {
      const { store } = createStore(base());
      const before = store.schema();
      const schemaWrites: unknown[] = [];
      // watchState runs synchronously on every patchState, so it counts writes exactly.
      TestBed.runInInjectionContext(() => watchState(store, (state) => schemaWrites.push(state.schema)));
      schemaWrites.length = 0;
      store.applyRemoteBatch([
         { kind: 'table.moved', tableId: 't1', x: 1, y: 1 },
         { kind: 'table.moved', tableId: 't2', x: 2, y: 2 },
         { kind: 'element.deleted', elementId: 'e2' },
      ]);
      expect(schemaWrites).toHaveLength(1);
      expect(store.schema()).not.toBe(before);
      expect(store.schema()!.tables.map((t) => [t.x, t.y])).toEqual([
         [1, 1],
         [2, 2],
      ]);
      expect(store.schema()!.elements.map((e) => e.id)).toEqual(['e1']);
   });

   it('applyRemoteBatch with nothing to change keeps the same schema object', () => {
      const { store } = createStore(base());
      const before = store.schema();
      store.applyRemoteBatch([{ kind: 'table.created', table: table('t1') }]);
      expect(store.schema()).toBe(before);
   });
});

// ---- optimistic saves --------------------------------------------------------------------------

describe('ProjectStore optimistic saves', () => {
   it('deletes an element locally at once, before the request resolves', async () => {
      const { store, api } = createStore({ elements: [element('e1'), element('e2')] });
      const pending = new Subject<void>();
      api.elements.remove.mockReturnValue(pending);
      patchState(unprotected(store), { selectedElementIds: ['e1', 'e2'] });

      await store.deleteElement('e1');

      expect(store.schema()!.elements.map((e) => e.id)).toEqual(['e2']);
      expect(store.selectedElementIds()).toEqual(['e2']);
   });

   it('rolls a failed element delete back to its original position and tells the user', async () => {
      const { store, api } = createStore({
         elements: [
            element('e1'),
            element('e2'),
            element('arrow', { endBinding: { targetKind: 'element', targetId: 'e1' } }),
         ],
      });
      api.elements.remove.mockReturnValue(throwError(() => new Error('500')));

      await store.deleteElement('e1');
      await settle();

      // The element comes back at its old index, and the cascade (cleared binding) is undone too.
      expect(store.schema()!.elements.map((e) => e.id)).toEqual(['e1', 'e2', 'arrow']);
      expect(store.schema()!.elements[2].endBinding).toEqual({ targetKind: 'element', targetId: 'e1' });
      expect(api.snackBar.open).toHaveBeenCalledWith(
         "Couldn't delete the element; the change was reverted.",
         'Dismiss',
         expect.anything()
      );
      expect(store.saveStatus()).toBe('error');
   });

   it('rollback restores only the rows the failed change touched', async () => {
      const { store, api } = createStore({ tables: [table('t1'), table('t2')] });
      api.tables.remove.mockReturnValue(throwError(() => new Error('500')));
      const deleting = store.deleteTable('t1');
      // A remote change to another row lands while the delete is in flight.
      store.applyRemote({ kind: 'table.moved', tableId: 't2', x: 50, y: 60 });
      await deleting;

      expect(store.schema()!.tables.map((t) => [t.id, t.x])).toEqual([
         ['t1', 0],
         ['t2', 50],
      ]);
   });

   it('sends deletes queued together as one batch request (perf round 2, PN-3)', async () => {
      const { store, api } = createStore({
         tables: [table('t1')],
         elements: [element('e1'), element('e2'), element('e3')],
      });
      await Promise.all([store.deleteElement('e1'), store.deleteElement('e2'), store.deleteTable('t1')]);
      await settle();

      expect(api.projects.batch).toHaveBeenCalledTimes(1);
      expect(api.projects.batch).toHaveBeenCalledWith('p1', {
         deletes: { elements: ['e1', 'e2'], tables: ['t1'] },
      });
      expect(api.elements.remove).not.toHaveBeenCalled();
      expect(api.tables.remove).not.toHaveBeenCalled();
      expect(store.schema()!.elements.map((e) => e.id)).toEqual(['e3']);
      expect(store.saveStatus()).toBe('saved');
   });

   it('falls back to one DELETE per row when the batch is refused, failing only the bad row', async () => {
      const { store, api } = createStore({ elements: [element('e1'), element('e2')] });
      api.projects.batch.mockReturnValueOnce(throwError(() => new Error('404')));
      api.elements.remove.mockImplementation((id?: unknown) =>
         id === 'e2' ? throwError(() => new Error('404')) : of(undefined)
      );
      await Promise.all([store.deleteElement('e1'), store.deleteElement('e2')]);
      await settle();
      await settle();

      expect(api.elements.remove).toHaveBeenCalledTimes(2);
      // e1 is gone; e2's own delete failed, so it is back.
      expect(store.schema()!.elements.map((e) => e.id)).toEqual(['e2']);
   });

   it('keeps a lone delete on its own endpoint', async () => {
      const { store, api } = createStore({ elements: [element('e1')] });
      await store.deleteElement('e1');
      await settle();
      expect(api.projects.batch).not.toHaveBeenCalled();
      expect(api.elements.remove).toHaveBeenCalledWith('e1');
   });

   it('reports saved after a successful delete', async () => {
      const { store } = createStore({ tables: [table('t1')] });
      await store.deleteTable('t1');
      expect(store.schema()!.tables).toEqual([]);
      expect(store.saveStatus()).toBe('saved');
   });

   describe('staged batch (moves and field edits)', () => {
      beforeEach(() => jest.useFakeTimers());
      afterEach(() => jest.useRealTimers());

      it('restacks locally and sends only the rows whose zIndex changed (P1.9)', async () => {
         const { store, api } = createStore({
            elements: [element('a', { zIndex: 0 }), element('b', { zIndex: 1 }), element('c', { zIndex: 2 })],
         });
         store.reorderElements(['a', 'c', 'b']);
         expect(store.schema()!.elements.map((e) => [e.id, e.zIndex])).toEqual([
            ['a', 0],
            ['c', 1],
            ['b', 2],
         ]);

         await jest.advanceTimersByTimeAsync(400);

         expect(api.projects.batch).toHaveBeenCalledWith('p1', {
            elements: [
               { id: 'c', zIndex: 1 },
               { id: 'b', zIndex: 2 },
            ],
         });
      });

      it('sends a move made just before switching projects to the project it was made in (PN-4)', async () => {
         const { store, api } = createStore({ elements: [element('e1')] });
         api.projects.getGraph.mockReturnValue(of({ schema: schema(), accessLevel: 'OWNER', project: { id: 'p2' } }));
         store.moveElement('e1', 10, 10);
         const loading = store.load('p2');
         await jest.advanceTimersByTimeAsync(400);
         await loading;
         expect(api.projects.batch).toHaveBeenCalledTimes(1);
         expect(api.projects.batch).toHaveBeenCalledWith('p1', { elements: [{ id: 'e1', x: 10, y: 10 }] });
         expect(store.projectId()).toBe('p2');
      });

      it('sends staged edits at once, as a keepalive request, when the page is closed (PN-4)', async () => {
         const { store, api } = createStore({ elements: [element('e1')] });
         store.moveElement('e1', 10, 10);
         globalThis.dispatchEvent(new Event('pagehide'));
         await jest.advanceTimersByTimeAsync(0);
         expect(api.projects.batchKeepalive).toHaveBeenCalledWith('p1', { elements: [{ id: 'e1', x: 10, y: 10 }] });
         await jest.advanceTimersByTimeAsync(400);
         expect(api.projects.batch).not.toHaveBeenCalled();
      });

      it('asks before leaving only while an ordinary write is unsent', async () => {
         const { store } = createStore({ elements: [element('e1')] });
         const leave = (): boolean => {
            const event = new Event('beforeunload', { cancelable: true });
            globalThis.dispatchEvent(event);
            return event.defaultPrevented;
         };
         store.moveElement('e1', 10, 10);
         expect(leave()).toBe(false); // the staged move went out as keepalive
         await jest.advanceTimersByTimeAsync(0);
         expect(leave()).toBe(false);
      });

      it('groups a selection in one PATCH /batch (PN-8)', async () => {
         const { store, api } = createStore({ tables: [table('t1')], elements: [element('e1'), element('e2')] });
         store.selectElement('e1');
         store.selectElement('e2', true);
         store.selectTable('t1', true);
         await store.groupSelection();
         await jest.advanceTimersByTimeAsync(400);

         expect(api.projects.batch).toHaveBeenCalledTimes(1);
         const body = api.projects.batch.mock.calls[0][1] as {
            tables: { id: string; groupId: string }[];
            elements: { id: string; groupId: string }[];
         };
         const gid = body.elements[0].groupId;
         expect(gid).toEqual(expect.any(String));
         expect(body.elements.map((e) => [e.id, e.groupId])).toEqual([
            ['e1', gid],
            ['e2', gid],
         ]);
         expect(body.tables).toEqual([{ id: 't1', groupId: gid }]);
         expect(api.elements.update).not.toHaveBeenCalled();
      });

      it('merges rapid moves of a row into one PATCH /batch after 400ms idle', async () => {
         const { store, api } = createStore({ elements: [element('e1')] });
         store.moveElement('e1', 10, 10);
         store.moveElement('e1', 20, 30);
         expect(store.schema()!.elements[0]).toMatchObject({ x: 20, y: 30 });
         expect(api.projects.batch).not.toHaveBeenCalled();

         await jest.advanceTimersByTimeAsync(400);

         expect(api.projects.batch).toHaveBeenCalledTimes(1);
         expect(api.projects.batch).toHaveBeenCalledWith('p1', { elements: [{ id: 'e1', x: 20, y: 30 }] });
      });

      it('rolls every row of a rejected batch back to where the gesture started', async () => {
         const { store, api } = createStore({
            elements: [element('e1', { x: 1, y: 2 })],
            tables: [table('t1', { x: 3, y: 4 })],
         });
         api.projects.batch.mockReturnValue(throwError(() => new Error('409')));
         store.moveElement('e1', 100, 100);
         store.moveElement('e1', 200, 200);
         store.moveTable('t1', 300, 300);

         await jest.advanceTimersByTimeAsync(400);

         expect(store.schema()!.elements[0]).toMatchObject({ x: 1, y: 2 });
         expect(store.schema()!.tables[0]).toMatchObject({ x: 3, y: 4 });
         expect(api.snackBar.open).toHaveBeenCalledWith(
            "Couldn't save your changes; the change was reverted.",
            'Dismiss',
            expect.anything()
         );
      });

      it('does not resurrect a row deleted after it was moved', async () => {
         const { store, api } = createStore({ elements: [element('e1')] });
         api.projects.batch.mockReturnValue(throwError(() => new Error('500')));
         store.moveElement('e1', 50, 50);
         // Deleting flushes the pending batch first, then removes the row.
         await store.deleteElementSilently('e1');
         await jest.advanceTimersByTimeAsync(400);

         expect(api.projects.batch).toHaveBeenCalledTimes(1);
         expect(store.schema()!.elements).toEqual([]);
      });
   });

   it('shows an optimistic element create at once with a client id', async () => {
      const { store, api } = createStore();
      const pending = new Subject<CanvasElementModel>();
      api.elements.create.mockReturnValue(pending);

      const created = await store.addElement({ ...element('ignored'), id: undefined } as never);

      expect(created?.id).toEqual(expect.any(String));
      expect(store.schema()!.elements.map((e) => e.id)).toEqual([created!.id]);
      expect(store.selectedElementIds()).toEqual([created!.id]);
   });

   it('removes a rejected create and never brings it back on a later rollback', async () => {
      const { store, api } = createStore();
      api.elements.create.mockReturnValue(throwError(() => new Error('409')));
      const created = await store.addElement({ ...element('x1'), id: 'x1' } as never);
      await settle();

      expect(store.schema()!.elements).toEqual([]);
      expect(store.selectedElementIds()).toEqual([]);
      expect(created?.id).toBe('x1');
      // A delete of a failed create is refused (nothing to restore later).
      await store.deleteElement('x1');
      expect(api.elements.remove).not.toHaveBeenCalled();
   });
});

describe('ProjectStore optimistic table creates (P3.2)', () => {
   it('shows a new table and column at once under client ids, before the server answers', async () => {
      const { store, api } = createStore();
      api.tables.create.mockReturnValue(new Subject());
      api.columns.create.mockReturnValue(new Subject());

      await store.addTable(10, 20);
      const table = store.tables()[0];
      expect(table).toMatchObject({ x: 10, y: 20, columns: [] });
      expect(store.selectedTableIds()).toEqual([table.id]);
      await settle();
      expect(api.tables.create).toHaveBeenCalledWith('p1', expect.objectContaining({ id: table.id }));

      await store.addColumn(table.id, { name: 'id', dataType: { name: 'INT' } });
      expect(store.tables()[0].columns).toEqual([expect.objectContaining({ name: 'id', isNullable: true })]);
   });

   it('sends column and index edits through the staged batch (P3.6)', async () => {
      jest.useFakeTimers();
      try {
         const { store, api } = createStore();
         await store.addTable(0, 0);
         const tableId = store.tables()[0].id;
         await store.addColumn(tableId, { name: 'a', dataType: { name: 'INT' } });
         await jest.advanceTimersByTimeAsync(0);
         const columnId = store.tables()[0].columns[0].id;
         await store.updateColumn(tableId, columnId, { name: 'b' });
         await store.updateColumn(tableId, columnId, { isNullable: false });
         expect(store.tables()[0].columns[0]).toMatchObject({ name: 'b', isNullable: false });
         await jest.advanceTimersByTimeAsync(400);
         expect(api.projects.batch).toHaveBeenCalledWith('p1', {
            columns: [{ id: columnId, name: 'b', isNullable: false }],
         });
      } finally {
         jest.useRealTimers();
      }
   });

   it('drops a table the server refuses', async () => {
      const { store, api } = createStore();
      api.tables.create.mockReturnValue(throwError(() => new Error('409')));
      await store.addTable(0, 0);
      await settle();
      expect(store.tables()).toEqual([]);
      expect(store.selectedTableIds()).toEqual([]);
   });
});

// ---- history -----------------------------------------------------------------------------------

describe('ProjectStore history', () => {
   beforeEach(() => jest.useFakeTimers());
   afterEach(() => jest.useRealTimers());

   it('starts every load with an empty history (PR-5)', async () => {
      const { store, api } = createStore({ elements: [element('e1', { strokeColor: '#111111' })] });
      api.projects.getGraph.mockReturnValue(of({ schema: schema(), accessLevel: 'OWNER', project: { id: 'p2' } }));
      await store.updateElement('e1', { strokeColor: '#222222' });
      expect(store.undoDepth()).toBe(1);
      await store.load('p2');
      expect(store.undoDepth()).toBe(0);
      expect(store.redoDepth()).toBe(0);
   });

   it('keeps at most MAX_UNDO_STEPS undo steps (PR-5)', async () => {
      const { store } = createStore({ elements: [element('e1')] });
      for (let i = 0; i < MAX_UNDO_STEPS + 5; i++) {
         await store.updateElement('e1', { strokeWidth: i + 1 });
      }
      expect(store.undoDepth()).toBe(MAX_UNDO_STEPS);
   });

   it('undoes and redoes a single element update', async () => {
      const { store } = createStore({ elements: [element('e1', { strokeColor: '#111111' })] });
      await store.updateElement('e1', { strokeColor: '#222222' });
      expect(store.undoDepth()).toBe(1);

      store.undoElement();
      await jest.advanceTimersByTimeAsync(0);
      expect(store.schema()!.elements[0].strokeColor).toBe('#111111');
      expect(store.undoDepth()).toBe(0);
      expect(store.redoDepth()).toBe(1);

      store.redoElement();
      await jest.advanceTimersByTimeAsync(0);
      expect(store.schema()!.elements[0].strokeColor).toBe('#222222');
   });

   it('records everything inside batchHistory as ONE undo step, undone in reverse order', async () => {
      const { store } = createStore({ elements: [element('e1', { x: 0 })] });
      await store.batchHistory(async () => {
         await store.updateElement('e1', { x: 10 });
         await store.updateElement('e1', { x: 20 });
         await store.updateElement('e1', { width: 300 });
      });
      expect(store.undoDepth()).toBe(1);

      store.undoElement();
      await jest.advanceTimersByTimeAsync(0);
      expect(store.schema()!.elements[0]).toMatchObject({ x: 0, width: 100 });

      store.redoElement();
      await jest.advanceTimersByTimeAsync(0);
      expect(store.schema()!.elements[0]).toMatchObject({ x: 20, width: 300 });
   });

   it('records a batch with a single entry as that entry, and an empty batch as nothing', async () => {
      const { store } = createStore({ elements: [element('e1')] });
      await store.batchHistory(async () => undefined);
      expect(store.undoDepth()).toBe(0);
      await store.batchHistory(() => store.updateElement('e1', { x: 5 }));
      expect(store.undoDepth()).toBe(1);
   });

   it('nested batchHistory calls join the outer batch', async () => {
      const { store } = createStore({ elements: [element('e1')] });
      await store.batchHistory(async () => {
         await store.updateElement('e1', { x: 5 });
         await store.batchHistory(() => store.updateElement('e1', { y: 5 }));
      });
      expect(store.undoDepth()).toBe(1);
   });

   it('batchHistorySync records several synchronous entries as ONE undo step', async () => {
      const { store } = createStore({ elements: [element('e1', { x: 0, y: 0 }), element('e2', { x: 0, y: 0 })] });
      store.moveItemsLocal({ elements: new Map([['e1', { x: 10, y: 0 }]]) });
      store.moveItemsLocal({ elements: new Map([['e2', { x: 0, y: 20 }]]) });
      store.batchHistorySync(() => {
         store.recordElementMove([{ id: 'e1', from: { x: 0, y: 0 }, to: { x: 10, y: 0 } }]);
         store.recordItemMoves(
            { elements: new Map([['e2', { x: 0, y: 0 }]]) },
            { elements: new Map([['e2', { x: 0, y: 20 }]]) }
         );
      });
      expect(store.undoDepth()).toBe(1);
      store.undoElement();
      await jest.advanceTimersByTimeAsync(0);
      expect(store.schema()!.elements.map((e) => [e.x, e.y])).toEqual([
         [0, 0],
         [0, 0],
      ]);
      store.redoElement();
      await jest.advanceTimersByTimeAsync(0);
      expect(store.schema()!.elements.map((e) => [e.x, e.y])).toEqual([
         [10, 0],
         [0, 20],
      ]);
   });

   it('commitElementEdit records a live (patchElementLocal) edit against the start snapshot', async () => {
      const { store } = createStore({ elements: [element('e1', { text: 'old', strokeColor: '#111111' })] });
      const start = store.schema()!.elements[0];
      store.patchElementLocal('e1', { text: 'new' });
      await store.commitElementEdit('e1', start, { text: 'new', runs: null });
      expect(store.undoDepth()).toBe(1);
      store.undoElement();
      await jest.advanceTimersByTimeAsync(0);
      expect(store.schema()!.elements[0].text).toBe('old');
      store.redoElement();
      await jest.advanceTimersByTimeAsync(0);
      expect(store.schema()!.elements[0].text).toBe('new');
   });

   it('commitElementEdit records nothing when the edit changed nothing', async () => {
      const { store } = createStore({ elements: [element('e1', { text: 'same' })] });
      const start = store.schema()!.elements[0];
      await store.commitElementEdit('e1', start, { text: 'same' });
      expect(store.undoDepth()).toBe(0);
   });

   it('a new edit clears the redo stack', async () => {
      const { store } = createStore({ elements: [element('e1')] });
      await store.updateElement('e1', { x: 5 });
      store.undoElement();
      await jest.advanceTimersByTimeAsync(0);
      expect(store.redoDepth()).toBe(1);
      await store.updateElement('e1', { y: 5 });
      expect(store.redoDepth()).toBe(0);
   });

   it('undo/redo themselves never push history entries', async () => {
      const { store } = createStore({ elements: [element('e1')] });
      await store.updateElement('e1', { x: 5 });
      store.undoElement();
      await jest.advanceTimersByTimeAsync(0);
      store.redoElement();
      await jest.advanceTimersByTimeAsync(0);
      expect([store.undoDepth(), store.redoDepth()]).toEqual([1, 0]);
   });

   it('undoing a delete re-creates the element under the same id', async () => {
      const { store, api } = createStore({ elements: [element('e1', { text: 'keep' })] });
      await store.deleteElement('e1');
      await jest.advanceTimersByTimeAsync(0);
      store.undoElement();
      await jest.advanceTimersByTimeAsync(0);

      expect(store.schema()!.elements.map((e) => [e.id, e.text])).toEqual([['e1', 'keep']]);
      expect(api.elements.create).toHaveBeenCalledWith('p1', expect.objectContaining({ id: 'e1' }));
   });

   it('redo after an undone create targets the re-created element, not the old id', async () => {
      const { store, api } = createStore();
      const created = (await store.addElement(element('ignored', { text: '' })))!;
      await store.updateElement(created.id, { text: 'hello' });

      store.undoElement();
      await jest.advanceTimersByTimeAsync(0);
      store.undoElement();
      await jest.advanceTimersByTimeAsync(0);
      expect(store.schema()!.elements).toEqual([]);
      api.projects.batch.mockClear();

      store.redoElement();
      await jest.advanceTimersByTimeAsync(0);
      store.redoElement();
      await jest.advanceTimersByTimeAsync(400);

      const [again] = store.schema()!.elements;
      expect(again.text).toBe('hello');
      const patched = api.projects.batch.mock.calls.flatMap(
         (c) => ((c as unknown[])[1] as { elements?: { id: string }[] }).elements ?? []
      );
      expect(patched.length).toBeGreaterThan(0);
      expect(patched.every((p) => p.id === again.id)).toBe(true);
   });

   it('history entries for a re-created element follow it through later undo/redo (moves, geometry)', async () => {
      const { store } = createStore();
      const created = (await store.addElement(element('ignored', { x: 0, y: 0 })))!;
      store.moveElement(created.id, 50, 50);
      store.recordElementMove([{ id: created.id, from: { x: 0, y: 0 }, to: { x: 50, y: 50 } }]);
      await store.commitElementGeometry(created.id, { width: 100 }, { width: 300 });

      for (let i = 0; i < 3; i++) {
         store.undoElement();
         await jest.advanceTimersByTimeAsync(0);
      }
      for (let i = 0; i < 3; i++) {
         store.redoElement();
         await jest.advanceTimersByTimeAsync(0);
      }
      expect(store.schema()!.elements).toEqual([expect.objectContaining({ x: 50, y: 50, width: 300 })]);
   });

   it('undo with an empty stack is a no-op', () => {
      const { store } = createStore();
      store.undoElement();
      store.redoElement();
      expect([store.undoDepth(), store.redoDepth()]).toEqual([0, 0]);
   });

   it('recordElementMove undoes a whole drag of several elements', async () => {
      const { store } = createStore({ elements: [element('a', { x: 10, y: 10 }), element('b', { x: 50, y: 50 })] });
      store.moveElement('a', 110, 10);
      store.moveElement('b', 150, 50);
      store.recordElementMove([
         { id: 'a', from: { x: 10, y: 10 }, to: { x: 110, y: 10 } },
         { id: 'b', from: { x: 50, y: 50 }, to: { x: 150, y: 50 } },
      ]);
      store.undoElement();
      await jest.advanceTimersByTimeAsync(0);
      expect(store.schema()!.elements.map((e) => e.x)).toEqual([10, 50]);
   });
});

// ---- importFile --------------------------------------------------------------------------------

// ---- ERD history -------------------------------------------------------------------------------

describe('ProjectStore ERD history', () => {
   beforeEach(() => jest.useFakeTimers());
   afterEach(() => jest.useRealTimers());

   const step = async (fn: () => void): Promise<void> => {
      fn();
      await jest.advanceTimersByTimeAsync(0);
   };

   it('undoing a table delete re-creates it with its columns, indexes and relationships under their ids', async () => {
      const users = table('users', { x: 5, y: 6, columns: [column('u.id'), column('u.name')] });
      const posts = table('posts', {
         columns: [column('p.id'), column('p.user')],
         indexes: [{ id: 'ix1', name: 'by_user', columnIds: ['p.user'], isUnique: false } as IndexModel],
      });
      const { store, api } = createStore({
         tables: [users, posts],
         relationships: [relationship('r1', 'u.id', 'p.user')],
      });
      await store.deleteTable('posts');
      await jest.advanceTimersByTimeAsync(0);
      expect(store.tables().map((t) => t.id)).toEqual(['users']);
      expect(store.relationships()).toEqual([]);

      await step(() => store.undoElement());
      const back = store.tables().find((t) => t.id === 'posts')!;
      expect(back.columns.map((c) => c.id)).toEqual(['p.id', 'p.user']);
      expect(back.indexes?.map((i) => [i.id, i.columnIds])).toEqual([['ix1', ['p.user']]]);
      expect(store.relationships().map((r) => [r.id, r.sourceColumnId, r.targetColumnId])).toEqual([
         ['r1', 'u.id', 'p.user'],
      ]);
      // One request for the table, its columns, index and relationship (perf round 2, RP2.2).
      expect(api.projects.insertContent).toHaveBeenCalledTimes(1);
      const sent = (api.projects.insertContent.mock.calls[0] as unknown as [string, { file: ProjectExportFile }])[1].file.schema;
      expect(sent.tables.map((t) => t.id)).toEqual(['posts']);
      expect(sent.relationships.map((r) => r.id)).toEqual(['r1']);
      expect(api.tables.create).not.toHaveBeenCalled();

      await step(() => store.redoElement());
      expect(store.tables().map((t) => t.id)).toEqual(['users']);
   });

   it('undoing a sequence diagram delete brings it back in one request, under its ids', async () => {
      const { store, api } = createStore({
         sequenceDiagrams: [diagram('d1')],
         lifelines: [lifeline('l1', 'd1'), lifeline('l2', 'd1', { x: 300, order: 1 })],
         sequenceMessages: [message('m1', 'd1', 'l1', 'l2', 80)],
      });
      await store.deleteSequence('d1');
      await jest.advanceTimersByTimeAsync(0);
      expect(store.sequenceDiagrams()).toEqual([]);
      await step(() => store.undoElement());
      expect(api.projects.insertContent).toHaveBeenCalledTimes(1);
      expect(store.sequenceDiagrams().map((d) => d.id)).toEqual(['d1']);
      expect(store.lifelines().map((l) => l.id).sort()).toEqual(['l1', 'l2']);
      expect(store.sequenceMessages().map((m) => [m.id, m.fromLifelineId, m.toLifelineId])).toEqual([['m1', 'l1', 'l2']]);
   });

   it('undoes adding a table, and redo brings it back', async () => {
      const { store } = createStore();
      await store.addTable(10, 20);
      await jest.advanceTimersByTimeAsync(0);
      const id = store.tables()[0].id;
      await step(() => store.undoElement());
      expect(store.tables()).toEqual([]);
      await step(() => store.redoElement());
      expect(store.tables().map((t) => [t.id, t.x, t.y])).toEqual([[id, 10, 20]]);
   });

   it('undoes a table rename and a column edit', async () => {
      const { store } = createStore({ tables: [table('t1', { name: 'old', columns: [column('c1', { name: 'a' })] })] });
      await store.updateTable('t1', { name: 'new' });
      await store.updateColumn('t1', 'c1', { name: 'b', isNullable: false });
      await step(() => store.undoElement());
      expect(store.tables()[0].columns[0]).toMatchObject({ name: 'a', isNullable: true });
      await step(() => store.undoElement());
      expect(store.tables()[0].name).toBe('old');
      await step(() => store.redoElement());
      expect(store.tables()[0].name).toBe('new');
   });

   it('undoes a column reorder', async () => {
      const { store } = createStore({ tables: [table('t1', { columns: [column('a'), column('b'), column('c')] })] });
      store.reorderColumns('t1', ['c', 'a', 'b']);
      await step(() => store.undoElement());
      expect(store.tables()[0].columns.map((c) => c.id)).toEqual(['a', 'b', 'c']);
   });

   it('undoes deleting a relationship and changing its type', async () => {
      const { store, api } = createStore({
         tables: [table('t1', { columns: [column('a')] }), table('t2', { columns: [column('b')] })],
         relationships: [relationship('r1', 'a', 'b')],
      });
      await store.updateRelationship('r1', { type: 'ONE_TO_ONE' as RelationshipModel['type'] });
      await store.deleteRelationship('r1');
      await jest.advanceTimersByTimeAsync(0);
      expect(store.relationships()).toEqual([]);

      await step(() => store.undoElement());
      expect(store.relationships().map((r) => [r.id, r.type])).toEqual([['r1', 'ONE_TO_ONE']]);
      expect(api.relationships.create).toHaveBeenCalledWith('p1', expect.objectContaining({ id: 'r1' }));
      await step(() => store.undoElement());
      expect(store.relationships()[0].type).toBe('ONE_TO_MANY');
   });

   it('undoes deleting an index', async () => {
      const ix = { id: 'ix1', name: 'i', columnIds: ['a'], isUnique: true } as IndexModel;
      const { store } = createStore({ tables: [table('t1', { columns: [column('a')], indexes: [ix] })] });
      await store.deleteIndex('t1', 'ix1');
      await jest.advanceTimersByTimeAsync(0);
      expect(store.tables()[0].indexes).toEqual([]);
      await step(() => store.undoElement());
      expect(store.tables()[0].indexes).toEqual([expect.objectContaining({ id: 'ix1', isUnique: true })]);
   });

   it('recordTableDrag undoes a table drag and the relationship bends that moved with it', async () => {
      const { store } = createStore({
         tables: [table('t1', { x: 50, y: 60, columns: [column('a')] }), table('t2', { columns: [column('b')] })],
         relationships: [{ ...relationship('r1', 'a', 'b'), waypoints: [{ x: 70, y: 80 }] }],
      });
      store.recordTableDrag(
         [{ id: 't1', from: { x: 0, y: 0 }, to: { x: 50, y: 60 } }],
         [{ id: 'r1', from: [{ x: 20, y: 20 }], to: [{ x: 70, y: 80 }] }]
      );
      await step(() => store.undoElement());
      expect(store.tables()[0]).toMatchObject({ x: 0, y: 0 });
      expect(store.relationships()[0].waypoints).toEqual([{ x: 20, y: 20 }]);
      await step(() => store.redoElement());
      expect(store.tables()[0]).toMatchObject({ x: 50, y: 60 });
   });
});

describe('ProjectStore.importFile', () => {
   it('applies the returned mutations and selects the imported tables, elements and diagrams', async () => {
      const { store, api } = createStore({ tables: [table('existing')] });
      const mutations: SchemaMutation[] = [
         { kind: 'table.created', table: table('t-new') },
         { kind: 'column.created', tableId: 't-new', column: column('c-new') },
         { kind: 'element.created', element: element('e-new') },
         { kind: 'sequenceDiagram.created', diagram: diagram('d-new') },
         { kind: 'lifeline.created', lifeline: lifeline('l-new', 'd-new') },
      ];
      api.projects.importInto.mockReturnValue(of({ mutations }));
      patchState(unprotected(store), { selectedRelationshipIds: ['old'] });

      const count = await store.importFile({ any: 'file' }, { x: 100, y: 200 });

      expect(count).toBe(5);
      expect(api.projects.importInto).toHaveBeenCalledWith('p1', { file: { any: 'file' }, anchor: { x: 100, y: 200 } });
      expect(store.schema()!.tables.map((t) => t.id)).toEqual(['existing', 't-new']);
      expect(store.schema()!.tables[1].columns.map((c) => c.id)).toEqual(['c-new']);
      expect(store.selectedTableIds()).toEqual(['t-new']);
      expect(store.selectedElementIds()).toEqual(['e-new']);
      expect(store.selectedDiagramIds()).toEqual(['d-new']);
      expect(store.selectedRelationshipIds()).toEqual([]);
      expect(store.selectedLifelineIds()).toEqual([]);
   });

   it('throws when no project is open', async () => {
      const { store } = createStore();
      patchState(unprotected(store), { projectId: null });
      await expect(store.importFile({}, { x: 0, y: 0 })).rejects.toThrow('No project is open.');
   });
});

// ---- view state (perf P1.1-P1.3) --------------------------------------------------------------

describe('ProjectStore remote restack', () => {
   it('re-sorts elements when a remote update changes a zIndex (they draw in array order)', () => {
      const { store } = createStore({
         elements: [element('a', { zIndex: 0 }), element('b', { zIndex: 1 }), element('c', { zIndex: 2 })],
      });
      store.applyRemoteBatch([
         { kind: 'element.updated', element: element('c', { zIndex: 1 }) },
         { kind: 'element.updated', element: element('b', { zIndex: 2 }) },
      ]);
      expect(store.schema()!.elements.map((e) => e.id)).toEqual(['a', 'c', 'b']);
   });
});

describe('ProjectStore resync after a reconnect (perf round 2, PN-5)', () => {
   it('sends pending edits first, then takes the server copy', async () => {
      const { store, api } = createStore({ elements: [element('e1')] });
      const server = schema({ elements: [element('e1', { x: 10, y: 10 }), element('e2')] });
      api.projects.getGraph.mockReturnValue(of({ schema: server, accessLevel: 'OWNER', project: { id: 'p1' } }));
      store.moveElement('e1', 10, 10);

      await store.resync();

      expect(api.projects.batch).toHaveBeenCalledWith('p1', { elements: [{ id: 'e1', x: 10, y: 10 }] });
      expect(api.projects.batch.mock.invocationCallOrder[0]).toBeLessThan(
         api.projects.getGraph.mock.invocationCallOrder[0]
      );
      expect(store.schema()!.elements.map((e) => e.id)).toEqual(['e1', 'e2']);
   });

   it('drops the answer when the user edited while it was on its way', async () => {
      const { store, api } = createStore({ elements: [element('e1')] });
      const reply = new Subject<unknown>();
      const answer = (v: unknown): void => {
         reply.next(v);
         reply.complete();
      };
      api.projects.getGraph.mockReturnValue(reply);
      const done = store.resync();
      await Promise.resolve();
      await Promise.resolve();
      store.moveElement('e1', 50, 50);
      answer({ schema: schema({ elements: [] }), accessLevel: 'OWNER', project: { id: 'p1' } });
      await done;
      expect(store.schema()!.elements.map((e) => e.id)).toEqual(['e1']);
   });
});

describe('ProjectStore view state', () => {
   afterEach(() => {
      jest.useRealTimers();
      localStorage.clear();
   });

   it('pans without touching the schema or calling the server, and remembers the view locally', () => {
      jest.useFakeTimers();
      const { store, api } = createStore({ elements: [element('e1')] });
      const before = store.schema();
      const slideFrames = store.slideFrames();

      store.setViewport(10, 20, 0.5);
      store.setViewport(30, 40, 0.75);

      expect(store.viewport()).toEqual({ x: 30, y: 40, zoom: 0.75 });
      expect(store.schema()).toBe(before);
      expect(store.slideFrames()).toBe(slideFrames);
      expect(localStorage.getItem('dd.viewport.p1')).toBeNull();
      jest.advanceTimersByTime(1000);
      expect(JSON.parse(localStorage.getItem('dd.viewport.p1')!)).toEqual({ x: 30, y: 40, zoom: 0.75 });
      expect(api.projects.updateViewport).not.toHaveBeenCalled();
   });

   it('writes a pending view on pagehide', () => {
      jest.useFakeTimers();
      const { store } = createStore();
      store.setViewport(1, 2, 3);
      window.dispatchEvent(new Event('pagehide'));
      expect(JSON.parse(localStorage.getItem('dd.viewport.p1')!)).toEqual({ x: 1, y: 2, zoom: 3 });
   });

   it('keeps a guide sandbox view in its local stand-in backend', () => {
      jest.useFakeTimers();
      const { store, api } = createStore();
      patchState(unprotected(store), { projectId: 'sandbox-x-1' });
      store.setViewport(5, 6, 1);
      jest.advanceTimersByTime(600);
      expect(api.projects.updateViewport).toHaveBeenCalledWith('sandbox-x-1', { viewportX: 5, viewportY: 6, zoom: 1 });
      expect(localStorage.length).toBe(0);
   });

   it("opens a project at this browser's last view of it, else at the server's", async () => {
      const { store, api } = createStore();
      const graph = (id: string) =>
         of({
            project: { id },
            accessLevel: 'OWNER',
            schema: schema({ viewport: { x: 7, y: 8, zoom: 2 }, home: { x: 1, y: 1, zoom: 1 }, themes: [] }),
         });
      api.projects.getGraph.mockImplementation(graph);

      await store.load('fresh');
      expect(store.viewport()).toEqual({ x: 7, y: 8, zoom: 2 });
      expect(store.home()).toEqual({ x: 1, y: 1, zoom: 1 });

      localStorage.setItem('dd.viewport.seen', JSON.stringify({ x: -3, y: 4, zoom: 0.5 }));
      await store.load('seen');
      expect(store.viewport()).toEqual({ x: -3, y: 4, zoom: 0.5 });

      localStorage.setItem('dd.viewport.broken', '{"x":"nope"}');
      await store.load('broken');
      expect(store.viewport()).toEqual({ x: 7, y: 8, zoom: 2 });
   });

   it('saves the home view and themes into their own slots', async () => {
      const { store, api } = createStore();
      const before = store.schema();
      await store.setHome({ x: 1, y: 2, zoom: 3 });
      await store.setCustomThemes([]);
      expect(store.home()).toEqual({ x: 1, y: 2, zoom: 3 });
      expect(api.projects.updateHome).toHaveBeenCalledWith('p1', { home: { x: 1, y: 2, zoom: 3 } });
      expect(api.projects.updateThemes).toHaveBeenCalledWith('p1', { themes: [] });
      expect(store.schema()).toBe(before);
   });

   it('saves theme records by id, sending only the changed ones (perf round 2, PN-9)', async () => {
      const { store, api } = createStore();
      const a = { id: 'a', name: 'A' } as SlideTheme;
      const b = { id: 'b', name: 'B' } as SlideTheme;
      await store.setCustomThemes([a, b]);
      const b2 = { id: 'b', name: 'B2' } as SlideTheme;
      const c = { id: 'c', name: 'C' } as SlideTheme;
      await store.patchCustomThemes([b2, c], ['a']);
      expect(store.customThemes()).toEqual([b2, c]); // b replaced in place, c appended
      expect(api.projects.patchThemes).toHaveBeenCalledWith('p1', { upsert: [b2, c], remove: ['a'] });
   });

   it('keeps derived slide and group collections stable across unrelated edits', () => {
      const frame = element('f1', { type: 'frame' as CanvasElementModel['type'], slide: { order: 0 } });
      const { store } = createStore({
         elements: [frame, element('a', { groupId: 'g', slideId: 'f1' }), element('b', { groupId: 'g' })],
      });
      const slideFrames = store.slideFrames();
      const groups = store.groups();
      const byItem = store.groupByItem();
      const hidden = store.hiddenBySlides();
      const fks = store.foreignKeyColumnIds();

      store.applyRemote({ kind: 'element.moved', elementId: 'b', x: 50, y: 60 });

      expect(store.schema()!.elements[2].x).toBe(50);
      expect(store.slideFrames()).toBe(slideFrames);
      expect(store.groups()).toBe(groups);
      expect(store.groupByItem()).toBe(byItem);
      expect(store.hiddenBySlides()).toBe(hidden);
      expect(store.foreignKeyColumnIds()).toBe(fks);
      expect(byItem.get('a')).toBe('g');
   });
});

// ---- bulk local moves (perf P2.1) ---------------------------------------------------------------

describe('ProjectStore cached graph (perf round 2, RP4.2)', () => {
   const cachedGraph = {
      project: { id: 'p9' },
      accessLevel: 'OWNER',
      schema: schema({ tables: [table('cached')], viewport: { x: 1, y: 2, zoom: 1 } }),
   };
   const serverGraph = {
      project: { id: 'p9' },
      accessLevel: 'OWNER',
      schema: schema({ tables: [table('server')], viewport: { x: 1, y: 2, zoom: 1 } }),
   };

   it("paints this browser's copy read-only, then the server's copy replaces it", async () => {
      const { store, api } = createStore();
      const reply = new Subject<unknown>();
      api.projects.getGraph.mockReturnValue(reply);
      api.graphCache.read.mockResolvedValue(cachedGraph);

      const loading = store.load('p9');
      await settle();
      expect(store.tables().map((t) => t.id)).toEqual(['cached']);
      expect(store.loading()).toBe(false);
      expect(store.stale()).toBe(true);
      expect(store.canEdit()).toBe(false);
      // Nothing is written from the cached copy: a save is refused and rolled back.
      await store.deleteTable('cached');
      await settle();
      expect(api.tables.remove).not.toHaveBeenCalled();
      expect(store.tables().map((t) => t.id)).toEqual(['cached']);

      store.setViewport(40, 50, 2);
      reply.next(serverGraph);
      reply.complete();
      await loading;
      expect(store.tables().map((t) => t.id)).toEqual(['server']);
      expect(store.stale()).toBe(false);
      expect(store.canEdit()).toBe(true);
      // The view the user moved to while it loaded stays.
      expect(store.viewport()).toEqual({ x: 40, y: 50, zoom: 2 });
   });

   it('never lets a late cache read replace the server copy', async () => {
      const { store, api } = createStore();
      api.projects.getGraph.mockReturnValue(of(serverGraph));
      let answer: (g: unknown) => void = () => undefined;
      api.graphCache.read.mockReturnValue(new Promise((r) => (answer = r)));

      await store.load('p9');
      answer(cachedGraph);
      await settle();
      expect(store.tables().map((t) => t.id)).toEqual(['server']);
      expect(store.stale()).toBe(false);
   });

   it("keeps the cached copy, read-only, when the server can't be reached", async () => {
      const { store, api } = createStore();
      const reply = new Subject<unknown>();
      api.projects.getGraph.mockReturnValue(reply);
      api.graphCache.read.mockResolvedValue(cachedGraph);
      const loading = store.load('p9');
      await settle();
      reply.error({ status: 0, message: 'offline' });
      await loading;
      expect(store.tables().map((t) => t.id)).toEqual(['cached']);
      expect(store.error()).toBeNull();
      expect(store.canEdit()).toBe(false);
      expect(api.snackBar.open).toHaveBeenCalled();
      expect(api.graphCache.remove).not.toHaveBeenCalled();
   });

   it('forgets the cached copy when the server refuses the project', async () => {
      const { store, api } = createStore();
      const reply = new Subject<unknown>();
      api.projects.getGraph.mockReturnValue(reply);
      api.graphCache.read.mockResolvedValue(cachedGraph);
      const loading = store.load('p9');
      await settle();
      reply.error({ status: 403, message: 'Forbidden' });
      await loading;
      expect(api.graphCache.remove).toHaveBeenCalledWith('p9');
      expect(store.schema()).toBeNull();
      expect(store.stale()).toBe(false);
      expect(store.error()).toBe('Forbidden');
   });

   it('does not make an effect that calls load depend on what the load reads', async () => {
      const { store, api } = createStore();
      api.projects.getGraph.mockReturnValue(of(serverGraph));
      TestBed.runInInjectionContext(() => effect(() => void store.load('p9')));
      TestBed.tick();
      await settle();
      expect(api.projects.getGraph).toHaveBeenCalledTimes(1);
      // The schema, view and themes change: the effect must not run again.
      patchState(unprotected(store), { schema: schema({ tables: [table('other')] }), customThemes: [] });
      TestBed.tick();
      await settle();
      expect(api.projects.getGraph).toHaveBeenCalledTimes(1);
   });

   it("keeps the server's copy for next time", async () => {
      jest.useFakeTimers();
      try {
         const { store, api } = createStore();
         api.projects.getGraph.mockReturnValue(of(serverGraph));
         await store.load('p9');
         jest.advanceTimersByTime(300);
         expect(api.graphCache.write).toHaveBeenCalledWith('p9', serverGraph);
      } finally {
         jest.useRealTimers();
      }
   });
});

describe('ProjectStore slide frame saves (perf round 2, RP5.3)', () => {
   it('sends only the slide keys an update changes, merged across a pause', async () => {
      jest.useFakeTimers();
      try {
         const frame = { ...element('f1'), type: 'frame', slide: { order: 0, presentation: 'Deck', notes: 'a' } } as CanvasElementModel;
         const { store, api } = createStore({ elements: [frame] });
         await store.updateElement('f1', { slide: { order: 3, presentation: 'Deck', notes: 'a' } });
         await store.updateElement('f1', { slide: { order: 3, presentation: 'Deck' } });
         expect(store.schema()!.elements[0].slide).toEqual({ order: 3, presentation: 'Deck' });
         await jest.advanceTimersByTimeAsync(500);
         expect(api.projects.batch).toHaveBeenCalledWith('p1', { elements: [{ id: 'f1', slidePatch: { order: 3, notes: null } }] });
      } finally {
         jest.useRealTimers();
      }
   });
});

describe('ProjectStore.moveItemsLocal', () => {
   beforeEach(() => jest.useFakeTimers());
   afterEach(() => jest.useRealTimers());

   const start = (): Partial<SchemaModel> => ({
      elements: [element('a'), element('b'), element('still', { x: 500 })],
      tables: [table('t1', { columns: [column('c1')] }), table('t2', { columns: [column('c2')] })],
      relationships: [relationship('r1', 'c1', 'c2')],
      sequenceDiagrams: [diagram('d1', { originY: 0, headerHeight: 40, rowSpacing: 60 })],
      lifelines: [lifeline('l1', 'd1', { x: 10 })],
      sequenceMessages: [message('m1', 'd1', 'l1', 'l1', 100)],
   });

   it('moves everything in one schema write and leaves untouched rows as they were', () => {
      const { store } = createStore(start());
      const still = store.schema()!.elements[2];
      const writes: unknown[] = [];
      TestBed.runInInjectionContext(() => watchState(store, (state) => writes.push(state.schema)));
      writes.length = 0;

      store.moveItemsLocal({
         elements: new Map([
            ['a', { x: 10, y: 20 }],
            ['b', { x: 30, y: 40 }],
         ]),
         tables: new Map([['t1', { x: 5, y: 6 }]]),
         waypoints: new Map([['r1', [{ x: 1, y: 2 }]]]),
         sequences: [
            {
               diagramId: 'd1',
               startXs: new Map([['l1', 10]]),
               dx: 7,
               startOriginY: 0,
               dy: 3,
               startRows: new Map([['m1', 1]]),
            },
         ],
      });

      expect(writes).toHaveLength(1);
      const s = store.schema()!;
      expect(s.elements.map((e) => [e.x, e.y])).toEqual([
         [10, 20],
         [30, 40],
         [500, 0],
      ]);
      expect(s.elements[2]).toBe(still);
      expect([s.tables[0].x, s.tables[0].y, s.tables[1].x]).toEqual([5, 6, 0]);
      expect(s.relationships[0].waypoints).toEqual([{ x: 1, y: 2 }]);
      expect(s.lifelines[0].x).toBe(17);
      expect(s.sequenceDiagrams[0].originY).toBe(3);
      expect(s.sequenceMessages[0].y).toBe(3 + 40 + 60);
   });

   it('stages the moved rows into one batch save (sequence shifts stay local)', async () => {
      const { store, api } = createStore(start());
      store.moveItemsLocal({
         elements: new Map([['a', { x: 1, y: 1 }]]),
         tables: new Map([['t2', { x: 2, y: 2 }]]),
         waypoints: new Map([['r1', []]]),
      });
      await jest.advanceTimersByTimeAsync(400);
      expect(api.projects.batch).toHaveBeenCalledTimes(1);
      expect(api.projects.batch).toHaveBeenCalledWith('p1', {
         tables: [{ id: 't2', x: 2, y: 2 }],
         elements: [{ id: 'a', x: 1, y: 1 }],
         relationships: [{ id: 'r1', waypoints: [] }],
      });
   });

   it('undoes and redoes a recorded multi-item move in one write each', async () => {
      const { store } = createStore(start());
      store.moveItemsLocal({
         elements: new Map([
            ['a', { x: 9, y: 9 }],
            ['b', { x: 8, y: 8 }],
         ]),
      });
      store.recordElementMove([
         { id: 'a', from: { x: 0, y: 0 }, to: { x: 9, y: 9 } },
         { id: 'b', from: { x: 0, y: 0 }, to: { x: 8, y: 8 } },
      ]);
      const writes: unknown[] = [];
      TestBed.runInInjectionContext(() => watchState(store, (state) => writes.push(state.schema)));
      writes.length = 0;
      const initial = store.schema();

      await store.undoElement();
      expect(
         store
            .schema()!
            .elements.slice(0, 2)
            .map((e) => [e.x, e.y])
      ).toEqual([
         [0, 0],
         [0, 0],
      ]);
      await store.redoElement();
      expect(store.schema()!.elements[0].x).toBe(9);
      // Each step is one schema change (history-depth patches leave the schema as is).
      expect(writes.filter((w, i) => w !== (i ? writes[i - 1] : initial))).toHaveLength(2);
   });
});
