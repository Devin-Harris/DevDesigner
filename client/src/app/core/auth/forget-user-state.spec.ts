import { forgetUserState } from './forget-user-state';

describe('forgetUserState (security round 2, CL-9)', () => {
   afterEach(() => {
      localStorage.clear();
      sessionStorage.clear();
   });

   it("removes the person's traces, keeps device settings, and reloads", async () => {
      localStorage.setItem('dd.lastProjectId', 'p1');
      localStorage.setItem('dd.viewport.p1', '{}');
      localStorage.setItem('dd.viewport.p2', '{}');
      localStorage.setItem('devdesigner.liveFrames.off', '["p1"]');
      localStorage.setItem('devdesigner.dockTools', '[]');
      sessionStorage.setItem('dd.oauthNonce', 'n');
      const reload = jest.fn();

      forgetUserState(reload);

      expect(Object.keys(localStorage)).toEqual(['devdesigner.dockTools']);
      expect(sessionStorage.getItem('dd.oauthNonce')).toBeNull();
      // After the cache databases are deleted (no IndexedDB here: at once).
      await new Promise((r) => setTimeout(r));
      expect(reload).toHaveBeenCalledTimes(1);
   });
});
