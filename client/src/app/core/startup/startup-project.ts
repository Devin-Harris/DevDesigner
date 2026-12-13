import { isSandboxId } from '../sandbox/sandbox.helpers';

/** The project the workspace reopens on a bare "/" (also wiped on sign-out). */
export const LAST_PROJECT_KEY = 'dd.lastProjectId';

export function readLastProject(): string | null {
   try {
      return localStorage.getItem(LAST_PROJECT_KEY);
   } catch {
      return null;
   }
}

/**
 * The project the first screen will open, known before the router or any feature chunk
 * has loaded: `/projects/:id`, or the remembered project on a bare "/". Null elsewhere
 * (guide, share links, admin) and for sandboxes (perf round 2, PN-2).
 */
export function startupProjectId(pathname: string): string | null {
   const deep = /^\/projects\/([^/?#]+)\/?$/.exec(pathname);
   const id = deep ? decodeURIComponent(deep[1]) : pathname === '/' ? readLastProject() : null;
   return id && !isSandboxId(id) ? id : null;
}
