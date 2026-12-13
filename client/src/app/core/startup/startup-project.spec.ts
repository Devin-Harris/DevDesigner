import { LAST_PROJECT_KEY, startupProjectId } from './startup-project';

describe('startupProjectId (perf round 2, PN-2)', () => {
   afterEach(() => localStorage.clear());

   it('reads a deep link, or the remembered project on a bare "/"', () => {
      expect(startupProjectId('/projects/abc-123')).toBe('abc-123');
      expect(startupProjectId('/projects/abc-123/')).toBe('abc-123');
      expect(startupProjectId('/')).toBeNull();
      localStorage.setItem(LAST_PROJECT_KEY, 'remembered');
      expect(startupProjectId('/')).toBe('remembered');
   });

   it('skips other screens and sandboxes', () => {
      localStorage.setItem(LAST_PROJECT_KEY, 'remembered');
      expect(startupProjectId('/guide/code')).toBeNull();
      expect(startupProjectId('/shared/tok')).toBeNull();
      expect(startupProjectId('/projects/abc/extra')).toBeNull();
      expect(startupProjectId('/projects/sandbox-guide-1')).toBeNull();
   });
});
