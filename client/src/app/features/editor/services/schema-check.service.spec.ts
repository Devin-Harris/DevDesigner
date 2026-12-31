import type { RelationshipModel, TableModel } from '@devdesigner/shared';
import { checkTables } from './schema-check.service';

const table = (id: string, name: string, columns: { id: string; name: string; type?: string; pk?: boolean }[]) =>
    
   ({
      id,
      name,
      columns: columns.map((c) => ({
         id: c.id,
         name: c.name,
         dataType: { name: c.type ?? 'INT' },
         isPrimaryKey: !!c.pk,
      })),
   }) as unknown as TableModel;

describe('checkTables', () => {
   it('finds nothing wrong with a project that has no tables', () => {
      expect(checkTables([], [])).toEqual([]);
   });

   it('lists what stops the SQL from running before what is only unusual', () => {
      const noKey = table('t1', 'users', [{ id: 'c1', name: 'email' }]);
      const twice = table('t2', 'orders', [
         { id: 'c2', name: 'id', pk: true },
         { id: 'c3', name: 'ID' },
      ]);
      expect(checkTables([noKey, twice], []).map((i) => [i.severity, i.targetId])).toEqual([
         ['error', 'c3'],
         ['warning', 't1'],
      ]);
   });

   it('warns about a relationship between different types', () => {
      const a = table('t1', 'users', [{ id: 'c1', name: 'id', pk: true }]);
      const b = table('t2', 'orders', [
         { id: 'c2', name: 'id', pk: true },
         { id: 'c3', name: 'user_id', type: 'VARCHAR' },
      ]);
       
      const rel = { id: 'r1', sourceColumnId: 'c1', targetColumnId: 'c3' } as RelationshipModel;
      expect(checkTables([a, b], [rel]).map((i) => i.targetId)).toEqual(['r1']);
   });
});
