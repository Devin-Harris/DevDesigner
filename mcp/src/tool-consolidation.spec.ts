// Perf round 2, RP6.4: retired tools leave tools/list but still answer, and the tools
// that absorbed them do the old jobs.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CanvasElementModel, SchemaModel } from '@devdesigner/shared';
import type { DevDesignerApi } from './api';
import { createServer } from './server';
import { RETIRED_TOOLS } from './tool-aliases';

const el = (p: Partial<CanvasElementModel> & { id: string }): CanvasElementModel =>
  ({ type: 'rectangle', x: 0, y: 0, width: 100, height: 60, angle: 0, zIndex: 0, ...p }) as CanvasElementModel;

function emptySchema(): SchemaModel {
  return {
    tables: [],
    relationships: [],
    sequenceDiagrams: [],
    lifelines: [],
    sequenceMessages: [],
    notes: [],
    elements: [],
  } as unknown as SchemaModel;
}

function fakeApi(schema: SchemaModel) {
  let n = 0;
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const api = {
    get: jest.fn(async (path: string) => {
      calls.push({ method: 'GET', path });
      return { project: { id: 'p', name: 'P' }, schema };
    }),
    post: jest.fn(async (path: string, body: Record<string, unknown>) => {
      calls.push({ method: 'POST', path, body });
      if (path.endsWith('/insert-content')) {
        const file = body.file as { schema: SchemaModel };
        return { mutations: file.schema.elements.map((element) => ({ kind: 'element.created', element })) };
      }
      n += 1;
      return { ...body, id: `new${n}` };
    }),
    patch: jest.fn(async (path: string, body: unknown) => {
      calls.push({ method: 'PATCH', path, body });
      return {};
    }),
    put: jest.fn(async () => ({})),
    delete: jest.fn(async () => undefined),
    cachedBodyBytes: () => 0,
    cacheBytes: () => 0,
  };
  return { api: api as unknown as DevDesignerApi, calls };
}

async function connect(schema: SchemaModel = emptySchema()) {
  const fake = fakeApi(schema);
  const server = createServer(fake.api);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'spec', version: '1' });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
    const text = r.content[0]?.text ?? '';
    return { error: r.isError ? text : undefined, value: r.isError ? undefined : (JSON.parse(text) as Record<string, unknown>) };
  };
  return { client, call, calls: fake.calls };
}

const batchOf = (calls: Array<{ method: string; path: string; body?: unknown }>) =>
  calls.filter((c) => c.method === 'PATCH' && c.path.includes('/batch')).map((c) => c.body as Record<string, Array<Record<string, unknown>>>);

describe('tool consolidation (perf round 2, RP6.4)', () => {
  it('leaves retired tools out of tools/list but lists what replaced them', async () => {
    const { client } = await connect();
    const names = new Set((await client.listTools()).tools.map((t) => t.name));
    for (const [old, replacement] of Object.entries(RETIRED_TOOLS)) {
      expect(names.has(old)).toBe(false);
      expect(names.has(replacement)).toBe(true);
    }
    expect(names.has('add_elements')).toBe(true);
  });

  it('still answers a retired tool', async () => {
    const { call } = await connect();
    const r = await call('list_changes', { projectId: 'p' });
    expect(r.error).toBeUndefined();
    expect(r.value).toMatchObject({ changes: [] });
  });

  it('undo_last_change dryRun lists the history without failing when it is empty', async () => {
    const { call } = await connect();
    const r = await call('undo_last_change', { projectId: 'p', dryRun: true });
    expect(r.value).toMatchObject({ history: [] });
  });

  it('update_messages changes endpoints and morph tags in one batch', async () => {
    const schema = emptySchema();
    schema.sequenceDiagrams.push({ id: 'd' } as never);
    schema.lifelines.push({ id: 'a', diagramId: 'd', label: 'Alice' } as never, { id: 'b', diagramId: 'd', label: 'Bob' } as never, { id: 'c', diagramId: 'd', label: 'Carol' } as never);
    schema.sequenceMessages.push({ id: 'm1', diagramId: 'd', fromLifelineId: 'a', toLifelineId: 'b', style: 'solid' } as never);
    const { call, calls } = await connect(schema);
    const ok = await call('update_messages', { projectId: 'p', updates: [{ messageId: 'm1', to: 'Carol', morph: 'reply', label: 'hi' }] });
    expect(ok.error).toBeUndefined();
    const [dto] = batchOf(calls);
    expect(dto.messages[0]).toMatchObject({ id: 'm1', toLifelineId: 'c', label: 'hi' });
    expect(typeof dto.messages[0].morphId).toBe('string');
    expect(dto.messages[0].fromLifelineId).toBeUndefined();
    const bad = await call('update_messages', { projectId: 'p', updates: [{ messageId: 'm1', to: 'Alice' }] });
    expect(bad.error).toMatch(/same participant at both ends/);
  });

  it('add_elements places several items without stacking them', async () => {
    const { call, calls } = await connect();
    const r = await call('add_elements', {
      projectId: 'p',
      items: [
        { type: 'rectangle', text: 'API' },
        { type: 'text', text: 'note' },
      ],
    });
    expect(r.value).toMatchObject({ created: 2 });
    const sent = calls.filter((c) => c.method === 'POST');
    expect(sent.map((c) => c.path)).toEqual(['/projects/p/insert-content']);
    const posts = (sent[0].body as { file: { schema: SchemaModel } }).file.schema.elements as unknown as Array<{ type: string; x: number; y: number; width: number; height: number; zIndex: number }>;
    expect(posts.map((p) => p.zIndex)).toEqual([0, 1]);
    expect(posts.map((p) => p.type)).toEqual(['rectangle', 'text']);
    const [a, b] = posts;
    const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    expect(overlap).toBe(false);
  });

  it('connect_items draws free-standing arrows from points', async () => {
    const { call, calls } = await connect();
    const r = await call('connect_items', { projectId: 'p', connections: [{ start: { x: 10, y: 20 }, end: { x: 110, y: 70 } }] });
    expect(r.error).toBeUndefined();
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.path).toBe('/projects/p/insert-content');
    const body = (post.body as { file: { schema: SchemaModel } }).file.schema.elements[0] as unknown as Record<string, unknown>;
    expect(body).toMatchObject({ type: 'arrow', x: 10, y: 20, points: [{ x: 0, y: 0 }, { x: 100, y: 50 }] });
    expect(body.startBinding).toBeUndefined();
    const missing = await call('connect_items', { projectId: 'p', connections: [{ to: 'x' }] });
    expect(missing.error).toMatch(/`from` or `start`/);
  });

  it('move_items on a slide frame moves the whole presentation', async () => {
    const schema = emptySchema();
    schema.elements.push(
      el({ id: 'f1', type: 'frame', x: 0, y: 0, width: 1280, height: 720, slide: { order: 0, presentation: 'Deck' } as never }),
      el({ id: 'f2', type: 'frame', x: 0, y: 0, width: 1280, height: 720, slide: { order: 1, presentation: 'Deck' } as never }),
      el({ id: 'box', slideId: 'f2', x: 100, y: 100 }),
    );
    const { call, calls } = await connect(schema);
    const r = await call('move_items', { projectId: 'p', items: ['f1'], dx: 500, dy: 0 });
    if (r.error) throw new Error(r.error);
    expect(r.value).toMatchObject({ movedPresentation: 'Deck' });
    const moved = batchOf(calls).flatMap((d) => d.elements ?? []);
    expect(moved.map((e) => e.id).sort()).toEqual(['box', 'f1', 'f2']);
    const mixed = await call('move_items', { projectId: 'p', items: ['f1', 'box'], dx: 5 });
    expect(mixed.error).toMatch(/whole presentation/);
  });

  it('set_morph_tag isolateUntagged gives untagged slide items their own id', async () => {
    const schema = emptySchema();
    schema.elements.push(
      el({ id: 'f1', type: 'frame', slide: { order: 0, presentation: 'Deck' } as never }),
      el({ id: 'loose', slideId: 'f1' }),
      el({ id: 'tagged', slideId: 'f1', morphId: 'tag:keep' }),
      el({ id: 'canvas' }),
    );
    const { call, calls } = await connect(schema);
    const r = await call('set_morph_tag', { projectId: 'p', isolateUntagged: true });
    expect(r.value).toMatchObject({ presentation: 'Deck', isolated: 1 });
    expect(batchOf(calls)[0].elements.map((e) => e.id)).toEqual(['loose']);
    const neither = await call('set_morph_tag', { projectId: 'p' });
    expect(neither.error).toMatch(/elementIds/);
  });

  it('add_slides refuses new-deck options on an existing deck, and afterSlide on a new one', async () => {
    const schema = emptySchema();
    schema.elements.push(el({ id: 'f1', type: 'frame', slide: { order: 0, presentation: 'Deck' } as never }));
    const { call } = await connect(schema);
    const slides = [{ title: 'Hi' }];
    expect((await call('add_slides', { projectId: 'p', presentation: 'deck', slides, design: 'Default' })).error).toMatch(/only apply to a new presentation/);
    expect((await call('add_slides', { projectId: 'p', presentation: 'Other', slides, afterSlide: '1' })).error).toMatch(/does not exist yet/);
  });

  it('create_design_from_spec rejects layout kinds it does not know', async () => {
    const { call } = await connect();
    const r = await call('create_design_from_spec', { projectId: 'p', name: 'X', layouts: { nonsense: [] } });
    expect(r.error).toMatch(/Unknown layout kind/);
  });
});
