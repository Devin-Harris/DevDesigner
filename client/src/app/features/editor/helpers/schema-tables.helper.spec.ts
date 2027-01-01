import type { TableModel } from '@devdesigner/shared';
import { schemaTables } from './schema-tables.helper';

const table = (id: string, slideId?: string): TableModel => ({
   id,
   name: id,
   x: 0,
   y: 0,
   color: '#000000',
   columns: [],
   indexes: [],
   ...(slideId ? { slideId } : {}),
});

describe('schemaTables', () => {
   it('leaves out copies that sit on slides', () => {
      expect(schemaTables([table('a'), table('b', 's1')]).map((t) => t.id)).toEqual(['a']);
   });

   it('keeps them when the project has no other tables', () => {
      expect(schemaTables([table('b', 's1')]).map((t) => t.id)).toEqual(['b']);
   });
});
