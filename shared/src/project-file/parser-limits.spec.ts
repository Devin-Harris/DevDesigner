import { PROJECT_EXPORT_FORMAT } from '../dto';
import { PROJECT_FILE_LIMITS, parseProjectExport } from './parser';

describe('parseProjectExport child-row caps (security round 2, DS-4)', () => {
  const base = (schema: Record<string, unknown>) => ({
    format: PROJECT_EXPORT_FORMAT,
    version: 1,
    project: { name: 'p', type: 'ERD' },
    schema: { tables: [], relationships: [], elements: [], ...schema },
  });
  const col = (i: number) => ({ id: `c${i}`, name: `c${i}`, dataType: { name: 'INT' } });

  it('refuses a table with more columns than the REST API allows, before parsing them', () => {
    const columns = Array.from({ length: PROJECT_FILE_LIMITS.columnsPerTable + 1 }, () => 'not even an object');
    expect(() => parseProjectExport(base({ tables: [{ id: 't', name: 't', columns }] }))).toThrow(/too many items/);
  });

  it('refuses too many columns across tables', () => {
    const per = PROJECT_FILE_LIMITS.columnsPerTable;
    const n = Math.ceil(PROJECT_FILE_LIMITS.columnsTotal / per) + 1;
    const tables = Array.from({ length: n }, (_, t) => ({ id: `t${t}`, name: `t${t}`, columns: Array.from({ length: per }, (_, i) => col(i)) }));
    expect(() => parseProjectExport(base({ tables }))).toThrow(/too many columns in all/);
  });

  it('caps relationships, messages, type args and index columns', () => {
    expect(() =>
      parseProjectExport(base({ relationships: new Array(PROJECT_FILE_LIMITS.relationships + 1).fill(0) })),
    ).toThrow(/too many items/);
    expect(() =>
      parseProjectExport(base({ sequenceMessages: new Array(PROJECT_FILE_LIMITS.sequenceMessages + 1).fill(0) })),
    ).toThrow(/too many items/);
    const args = new Array(PROJECT_FILE_LIMITS.typeArgs + 1).fill('a');
    expect(() =>
      parseProjectExport(base({ tables: [{ id: 't', name: 't', columns: [{ ...col(1), dataType: { name: 'ENUM', args } }] }] })),
    ).toThrow(/too many items/);
    const columnIds = new Array(PROJECT_FILE_LIMITS.columnsPerIndex + 1).fill('c1');
    expect(() =>
      parseProjectExport(base({ tables: [{ id: 't', name: 't', columns: [col(1)], indexes: [{ id: 'i', name: 'i', columnIds }] }] })),
    ).toThrow(/too many items/);
  });
});
