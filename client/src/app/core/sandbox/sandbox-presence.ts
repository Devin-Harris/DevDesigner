/**
 * Whether the sandbox backend may need to answer a request, without loading it: the
 * interceptor imports the backend (and the project-file parser it uses) only then, so
 * neither is in the startup bundle (perf round 2, PN-10).
 */
let active = false;

/** The backend exists in this tab (a guide or home sandbox was opened): route through it. */
export function markSandboxActive(): void {
   active = true;
}

/** A sandbox project's path, or any path once a sandbox exists (its entities, media). */
export function sandboxMayHandle(path: string): boolean {
   return active || path.startsWith('/projects/sandbox-');
}
