import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AdminGuard } from '../../identity/admin/admin.guard';
import { RATE_POLICY_KEY } from '../../platform/throttle/rate-limit';
import { ACCESS_POLICY_KEY, SESSION_ONLY_KEY, type AccessPolicy } from './access-policy';
import { ProjectAccessGuard } from './project-access.guard';

/**
 * Every route must declare its authorization (security S2.4). This spec loads every
 * controller under src/, lists its routes and compares each one's policy with the
 * table below, so a new route without `@RequiresAccess` / `@Public` / `@CallerScoped`
 * / `@AdminRoute` fails here, and so does a silently loosened one.
 *
 * Notation: `write:table(tableId)` = write access to the project that the table in
 * :tableId belongs to; `owner:project(projectId)` = owner of :projectId.
 */
/** Admin POSTs that only read (dry runs). Anything else under /admin must be a GET. */
const READ_ONLY_ADMIN_POSTS = ['POST /admin/hygiene/preview'];

const EXPECTED: Record<string, string> = {
  // auth
  'POST /auth/register': 'public',
  // Desktop-only (404 unless DESKTOP=true and the caller is loopback).
  'POST /auth/desktop': 'public',
  // Desktop-only control route (404 unless DESKTOP=true, loopback and the control token).
  'POST /desktop/backup': 'public',
  'GET /desktop/recent-projects': 'public',
  // Desktop sync (404 unless DESKTOP=true; the caller's own remotes and projects).
  'GET /sync/default-remote': 'caller',
  'GET /sync/remotes': 'caller',
  'POST /sync/remotes': 'caller',
  'DELETE /sync/remotes/:remoteId': 'caller',
  'PATCH /sync/remotes/:remoteId': 'caller',
  'GET /sync/remotes/:remoteId/projects': 'caller',
  'GET /sync/links': 'caller',
  'POST /sync/links': 'caller',
  'POST /sync/clone': 'caller',
  'POST /sync/links/:projectId/sync': 'caller',
  'GET /sync/links/:projectId/server-version': 'caller',
  'GET /sync/links/:projectId/merge-preview': 'caller',
  'POST /sync/links/:projectId/resolve': 'caller',
  'PATCH /sync/links/:projectId': 'caller',
  'DELETE /sync/links/:projectId': 'caller',
  'POST /auth/login': 'public',
  'POST /auth/logout': 'public',
  'GET /auth/me': 'public',
  // OAuth sign-in (state cookie + PKCE; the callback hands out a one-time code).
  'GET /auth/oauth/providers': 'public',
  'GET /auth/oauth/:provider': 'public',
  'GET /auth/oauth/:provider/callback': 'public',
  'POST /auth/oauth/exchange': 'public',
  'POST /auth/oauth/link': 'public',
  'POST /auth/password': 'caller',
  'GET /auth/password-reset': 'public',
  'POST /auth/password-reset': 'public',
  'POST /auth/password-reset/check': 'public',
  'POST /auth/password-reset/confirm': 'public',
  'GET /auth/api-tokens': 'caller',
  'POST /auth/api-tokens': 'caller',
  'DELETE /auth/api-tokens/:tokenId': 'caller',
  'POST /auth/logout-all': 'caller',
  'DELETE /auth/me': 'caller',
  'PATCH /auth/me/preferences': 'caller',
  // health, admin
  'GET /health': 'public',
  'GET /health/ready': 'public',
  'GET /admin/ping': 'admin',
  'GET /admin/overview': 'admin',
  'GET /admin/timeseries': 'admin',
  'GET /admin/features': 'admin',
  'GET /admin/retention': 'admin',
  'GET /admin/users': 'admin',
  'GET /admin/users/:userId': 'admin',
  'GET /admin/projects': 'admin',
  'GET /admin/storage': 'admin',
  'POST /admin/hygiene/preview': 'admin',
  'GET /admin/api-tokens': 'admin',
  'GET /admin/errors': 'admin',
  'GET /admin/realtime': 'admin',
  'GET /admin/events': 'admin',
  // projects
  'GET /projects': 'caller',
  'POST /projects': 'caller',
  'GET /projects/guest-count': 'caller',
  'GET /projects/revisions': 'caller',
  'POST /projects/claim-guest': 'caller',
  'POST /projects/adopt-guest': 'caller',
  'POST /projects/import': 'caller',
  'POST /projects/:projectId/import-content': 'write:project(projectId)',
  'POST /projects/:projectId/insert-content': 'write:project(projectId)',
  'POST /projects/:projectId/mirror-content': 'owner:project(projectId)',
  'GET /projects/:projectId/export-file': 'read:project(projectId)',
  'GET /projects/:projectId': 'read:project(projectId)',
  'PATCH /projects/:projectId': 'owner:project(projectId)',
  'PATCH /projects/:projectId/viewport': 'write:project(projectId)',
  'PATCH /projects/:projectId/home': 'write:project(projectId)',
  'PUT /projects/:projectId/themes': 'write:project(projectId)',
  'PATCH /projects/:projectId/themes': 'write:project(projectId)',
  'GET /projects/trash': 'caller',
  'POST /projects/trash/:projectId/restore': 'caller',
  'DELETE /projects/trash': 'caller',
  'DELETE /projects/trash/:projectId': 'caller',
  'GET /projects/:projectId/versions': 'write:project(projectId)',
  'POST /projects/:projectId/versions': 'write:project(projectId)',
  'GET /projects/:projectId/versions/:versionId': 'write:project(projectId)',
  'GET /projects/:projectId/versions/:versionId/file': 'write:project(projectId)',
  'POST /projects/:projectId/versions/:versionId/restore': 'write:project(projectId)',
  'PATCH /projects/:projectId/versions/:versionId': 'write:project(projectId)',
  'DELETE /projects/:projectId/versions/:versionId': 'owner:project(projectId)',
  'POST /projects/:projectId/duplicate': 'owner:project(projectId)',
  'DELETE /projects/:projectId': 'owner:project(projectId)',
  'GET /projects/:projectId/export': 'read:project(projectId)',
  // tables / columns / indexes / relationships
  'POST /projects/:projectId/tables': 'write:project(projectId)',
  'PATCH /tables/:tableId': 'write:table(tableId)',
  'PATCH /tables/:tableId/position': 'write:table(tableId)',
  'DELETE /tables/:tableId': 'write:table(tableId)',
  'POST /tables/:tableId/columns': 'write:table(tableId)',
  'PATCH /tables/:tableId/columns/reorder': 'write:table(tableId)',
  'PATCH /columns/:columnId': 'write:column(columnId)',
  'DELETE /columns/:columnId': 'write:column(columnId)',
  'POST /tables/:tableId/indexes': 'write:table(tableId)',
  'POST /telemetry': 'public',
  'PATCH /tables/:tableId/indexes/reorder': 'write:table(tableId)',
  'PATCH /indexes/:indexId': 'write:index(indexId)',
  'DELETE /indexes/:indexId': 'write:index(indexId)',
  'POST /projects/:projectId/relationships': 'write:project(projectId)',
  'PATCH /relationships/:relationshipId': 'write:relationship(relationshipId)',
  'DELETE /relationships/:relationshipId': 'write:relationship(relationshipId)',
  // canvas
  'POST /projects/:projectId/elements': 'write:project(projectId)',
  'PATCH /projects/:projectId/elements/reorder': 'write:project(projectId)',
  'PATCH /elements/:elementId': 'write:element(elementId)',
  'PATCH /elements/:elementId/position': 'write:element(elementId)',
  'DELETE /elements/:elementId': 'write:element(elementId)',
  'POST /projects/:projectId/images': 'write:project(projectId)',
  'POST /projects/:projectId/images/raw': 'write:project(projectId)',
  'GET /images/:imageId': 'read:image(imageId)',
  // sequence (children are additionally scoped `where { id, projectId }` in the service)
  'POST /projects/:projectId/sequence-diagrams': 'write:project(projectId)',
  'PATCH /projects/:projectId/sequence-diagrams/:diagramId': 'write:project(projectId)',
  'DELETE /projects/:projectId/sequence-diagrams/:diagramId': 'write:project(projectId)',
  'POST /projects/:projectId/lifelines': 'write:project(projectId)',
  'PATCH /projects/:projectId/lifelines/:lifelineId': 'write:project(projectId)',
  'PATCH /projects/:projectId/lifelines/:lifelineId/position': 'write:project(projectId)',
  'DELETE /projects/:projectId/lifelines/:lifelineId': 'write:project(projectId)',
  'POST /projects/:projectId/messages': 'write:project(projectId)',
  'PATCH /projects/:projectId/messages/:messageId': 'write:project(projectId)',
  'PATCH /projects/:projectId/messages/:messageId/position': 'write:project(projectId)',
  'DELETE /projects/:projectId/messages/:messageId': 'write:project(projectId)',
  // batch
  'PATCH /projects/:projectId/batch': 'write:project(projectId)',
  'POST /projects/:projectId/clone': 'write:project(projectId)',
  // sharing
  'POST /projects/:projectId/share': 'owner:project(projectId)+session',
  'GET /projects/:projectId/share': 'owner:project(projectId)+session',
  'DELETE /projects/:projectId/share/:linkId': 'owner:project(projectId)+session',
  'GET /shared/:token': 'public',
  'GET /shared-with-me': 'caller+session',
  'DELETE /shared-with-me/:projectId': 'caller',
  // user themes
  'GET /me/themes': 'caller',
  'POST /me/themes': 'caller',
  'DELETE /me/themes/:id': 'caller',
};

type Ctor = new (...args: never[]) => unknown;

function controllerFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return controllerFiles(full);
    return name.endsWith('.controller.ts') ? [full] : [];
  });
}

function joinPath(...parts: string[]): string {
  return (
    '/' +
    parts
      .flatMap((p) => p.split('/'))
      .filter(Boolean)
      .join('/')
  );
}

function describePolicy(policy: AccessPolicy | undefined): string {
  if (!policy) return 'MISSING';
  if (policy.kind !== 'project') return policy.kind;
  return `${policy.access}:${policy.from}(${policy.param})`;
}

interface Route {
  key: string;
  policy: string;
  guarded: boolean;
  adminGuarded: boolean;
  ratePolicy: string | undefined;
  file: string;
}

function collectRoutes(): Route[] {
  const root = join(__dirname, '..', '..');
  const routes: Route[] = [];
  for (const file of controllerFiles(root)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(file) as Record<string, unknown>;
    for (const exported of Object.values(mod)) {
      if (typeof exported !== 'function') continue;
      const ctor = exported as Ctor;
      const base = Reflect.getMetadata(PATH_METADATA, ctor) as string | undefined;
      if (base === undefined) continue; // not a controller
      const classPolicy = Reflect.getMetadata(ACCESS_POLICY_KEY, ctor) as AccessPolicy | undefined;
      for (const name of Object.getOwnPropertyNames(ctor.prototype)) {
        if (name === 'constructor') continue;
        const handler = (ctor.prototype as Record<string, unknown>)[name] as object;
        const path = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
        if (path === undefined) continue; // helper, not a route
        const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number];
        const policy = (Reflect.getMetadata(ACCESS_POLICY_KEY, handler) as AccessPolicy | undefined) ?? classPolicy;
        const guards = [
          ...((Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[]) ?? []),
          ...((Reflect.getMetadata(GUARDS_METADATA, ctor) as unknown[]) ?? []),
        ];
        routes.push({
          key: `${method} ${joinPath(base, path)}`,
          policy:
            describePolicy(policy) +
            ((Reflect.getMetadata(SESSION_ONLY_KEY, handler) ?? Reflect.getMetadata(SESSION_ONLY_KEY, ctor)) ? '+session' : ''),
          guarded: guards.includes(ProjectAccessGuard),
          adminGuarded: guards.includes(AdminGuard),
          ratePolicy:
            (Reflect.getMetadata(RATE_POLICY_KEY, handler) as string | undefined) ??
            (Reflect.getMetadata(RATE_POLICY_KEY, ctor) as string | undefined),
          file: relative(root, file),
        });
      }
    }
  }
  return routes;
}

describe('route access policies', () => {
  const routes = collectRoutes();

  it('finds the controllers', () => {
    expect(routes.length).toBeGreaterThan(50);
  });

  it('every route declares a policy', () => {
    const missing = routes.filter((r) => r.policy === 'MISSING').map((r) => `${r.key} (${r.file})`);
    expect(missing).toEqual([]);
  });

  it('routes that return share-link credentials are session-only (security round 2, AU-4)', () => {
    const shareRoutes = routes.filter((r) => /\/share(\/|$)|shared-with-me$/.test(r.key) && !r.key.startsWith('DELETE /shared-with-me'));
    expect(shareRoutes.length).toBeGreaterThanOrEqual(4);
    expect(shareRoutes.filter((r) => !r.policy.endsWith('+session')).map((r) => r.key)).toEqual([]);
  });

  it('every route matches the reviewed route -> access table', () => {
    const actual = Object.fromEntries(routes.map((r) => [r.key, r.policy]));
    expect(actual).toEqual(EXPECTED);
  });

  it('every admin route is behind AdminGuard and the admin rate limit, and only admin routes are', () => {
    const admin = routes.filter((r) => r.policy === 'admin');
    expect(admin.length).toBeGreaterThan(10);
    expect(admin.filter((r) => !r.adminGuarded || r.ratePolicy !== 'admin').map((r) => r.key)).toEqual([]);
    // The admin API is read-only: GETs, plus the hygiene dry run (counts only, deletes nothing).
    const isAdminPath = (key: string): boolean => key.startsWith('GET /admin') || READ_ONLY_ADMIN_POSTS.includes(key);
    expect(routes.filter((r) => isAdminPath(r.key) !== (r.policy === 'admin')).map((r) => r.key)).toEqual([]);
    expect(admin.every((r) => r.key.startsWith('GET ') || READ_ONLY_ADMIN_POSTS.includes(r.key))).toBe(true);
  });

  it('every project route is actually guarded by ProjectAccessGuard', () => {
    const unguarded = routes.filter((r) => r.policy.includes(':') && !r.guarded).map((r) => r.key);
    expect(unguarded).toEqual([]);
  });
});
