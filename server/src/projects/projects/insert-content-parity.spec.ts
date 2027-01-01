// Perf round 2, RP6.3 / RP2.6: the MCP builds layout frames, placeholders and shapes as
// create bodies with their own ids and zIndex, then sends them in one insert-content
// instead of one POST /elements each. Parity: the same body stores the same row both ways.

import { DataSource } from 'typeorm';
import {
  DEFAULT_THEME,
  PROJECT_EXPORT_FORMAT,
  PROJECT_EXPORT_VERSION,
  parseProjectExport,
  themeTokensOnly,
} from '@devdesigner/shared';
import { Project } from './project.entity';
import { writeSchemaInto } from '../project-file/project-import.writer';
import { ElementEntity } from '../canvas/elements/element.entity';
import { ElementsService } from '../canvas/elements/elements.service';
import type { CreateElementDto } from '../canvas/elements/dto/create-element.dto';

const FRAME_A = 'a0000000-0000-4000-8000-000000000001';
const FRAME_B = 'b0000000-0000-4000-8000-000000000001';

/** Bodies shaped like the MCP's frameDto / itemDto / placeholder copies, each with an id. */
function bodies(frame: string, n: number): Array<Record<string, unknown>> {
  const id = (k: number) => `${frame.slice(0, 1)}000000${k}-0000-4000-8000-00000000000${n}`;
  // What the MCP stamps on a layout frame: the theme's tokens plus its design and layout set.
  const theme = { ...themeTokensOnly(DEFAULT_THEME), designId: 'd1', layoutsId: 'l1' };
  return [
    {
      id: frame,
      type: 'frame',
      x: 100,
      y: 50,
      width: 1280,
      height: 720,
      angle: 0,
      strokeColor: '$muted',
      backgroundColor: '$background',
      fillStyle: 'solid',
      strokeWidth: 1.5,
      strokeStyle: 'solid',
      opacity: 100,
      cornerRadius: 0,
      zIndex: 10,
      slide: { presentation: 'Deck', layout: true, order: -3, layoutName: 'Title', layoutKind: 'title', layoutSetId: 'l1', theme },
    },
    {
      id: id(1),
      type: 'text',
      x: 196,
      y: 300,
      width: 1088,
      height: 77,
      angle: 0,
      opacity: 100,
      cornerRadius: 0,
      strokeStyle: 'solid',
      slideId: frame,
      text: 'Title',
      fontSize: 64,
      fontFamily: '$heading',
      strokeColor: '$heading',
      fillStyle: 'none',
      strokeWidth: 1,
      bold: true,
      italic: false,
      textAlign: 'center',
      wrap: true,
      placeholder: { role: 'title', prompt: 'Title' },
      zIndex: 11,
    },
    {
      id: id(2),
      type: 'rectangle',
      x: 196,
      y: 400,
      width: 200,
      height: 4,
      angle: 0,
      opacity: 100,
      cornerRadius: 0,
      strokeStyle: 'solid',
      slideId: frame,
      strokeColor: '$accent1',
      backgroundColor: '$accent1',
      fillStyle: 'solid',
      strokeWidth: 1,
      zIndex: 12,
    },
    {
      id: id(3),
      type: 'line',
      x: 200,
      y: 500,
      width: 300,
      height: 0,
      angle: 0,
      opacity: 80,
      cornerRadius: 0,
      strokeStyle: 'dashed',
      slideId: frame,
      strokeColor: '$muted',
      fillStyle: 'none',
      strokeWidth: 2,
      points: [
        { x: 0, y: 0 },
        { x: 300, y: 0 },
      ],
      endArrowhead: 'arrow',
      zIndex: 13,
    },
  ];
}

describe('insert-content stores what POST /elements stores (RP6.3 parity)', () => {
  let ds: DataSource;
  let projectId: string;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [__dirname + '/../../**/*.entity.ts'],
      synchronize: true,
    });
    await ds.initialize();
    projectId = (await ds.getRepository(Project).save({ name: 'P' })).id;
  });

  afterEach(async () => {
    await ds.destroy();
  });

  it('writes the same rows for layout frames, placeholders, bars and lines', async () => {
    const noop = new Proxy({}, { get: () => async () => undefined });
    const service = new ElementsService(
      ds.getRepository(ElementEntity),
      ds.getRepository(Project),
      noop as never,
      noop as never,
      noop as never,
      noop as never,
    );
    // One way: a POST each.
    for (const body of bodies(FRAME_A, 1)) await service.create(projectId, body as unknown as CreateElementDto);
    // The other: one insert, parsed and written as /insert-content does.
    const { schema } = parseProjectExport({
      format: PROJECT_EXPORT_FORMAT,
      version: PROJECT_EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      project: { name: 'x', description: null, type: 'ERD' },
      schema: {
        tables: [],
        relationships: [],
        notes: [],
        sequenceDiagrams: [],
        lifelines: [],
        sequenceMessages: [],
        viewport: { x: 0, y: 0, zoom: 1 },
        home: null,
        elements: bodies(FRAME_B, 2),
      },
    });
    await ds.transaction((manager) =>
      writeSchemaInto(manager, projectId, schema, {
        keepIds: true,
        linkExisting: { elementIds: new Set(), tableIds: new Set() },
      }),
    );

    const rows = await ds.getRepository(ElementEntity).find({ where: { projectId } });
    const strip = (r: ElementEntity) => {
      const { id: _id, slideId, createdAt: _c, updatedAt: _u, ...rest } = r as ElementEntity & {
        createdAt?: unknown;
        updatedAt?: unknown;
      };
      // The slide config is the same object; only its key order may differ.
      const slideJson = rest.slideJson ? (JSON.parse(rest.slideJson) as unknown) : null;
      return { ...rest, slideJson, slideId: slideId ? 'frame' : null };
    };
    const posted = bodies(FRAME_A, 1).map((b) => rows.find((r) => r.id === b.id)!);
    const inserted = bodies(FRAME_B, 2).map((b) => rows.find((r) => r.id === b.id)!);
    expect(posted.every(Boolean) && inserted.every(Boolean)).toBe(true);
    expect(inserted.map(strip)).toEqual(posted.map(strip));
  });
});
