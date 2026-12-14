import { deleteGraphCache } from '../cache/idb-graph-cache.backend';

/** localStorage keys that describe what the signed-in person did (not device settings). */
const USER_KEYS = ['dd.lastProjectId', 'devdesigner.liveFrames.off'];
const USER_KEY_PREFIXES = ['dd.viewport.'];
/** sessionStorage keys tied to the signed-in person. */
const USER_SESSION_KEYS = ['dd.oauthNonce'];

/**
 * Security round 2, CL-9: after signing out (or deleting the account) nothing the
 * person saw may stay in this tab for whoever uses the browser next. Their traces in
 * browser storage are removed (the last project, per-project views, live-frame
 * choices, the IndexedDB copies of project graphs; device settings such as the theme
 * stay), and the page is loaded fresh, which drops every in-memory cache (project lists,
 * thumbnails, images, themes). The reload waits for the database delete, at most a second.
 */
export function forgetUserState(reload: () => void = () => globalThis.location?.assign('/')): void {
   try {
      const local = globalThis.localStorage;
      if (local) {
         for (const key of USER_KEYS) local.removeItem(key);
         for (let i = local.length - 1; i >= 0; i--) {
            const key = local.key(i);
            if (key && USER_KEY_PREFIXES.some((p) => key.startsWith(p))) local.removeItem(key);
         }
      }
      for (const key of USER_SESSION_KEYS) globalThis.sessionStorage?.removeItem(key);
   } catch {
      // Storage unavailable: the reload still clears memory.
   }
   void deleteGraphCache().then(reload);
}
