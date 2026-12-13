import type { AccessLevel } from '@devdesigner/shared';
import type { Request } from 'express';
import type { ProjectEntityKind } from './entity-project-resolver';

export type RequiredAccess = 'read' | 'write' | 'owner';

export type AccessPolicy =
  | { kind: 'project'; access: RequiredAccess; from: ProjectEntityKind; param: string }
  | { kind: 'public' }
  | { kind: 'caller' }
  | { kind: 'admin' };

export const ACCESS_POLICY_KEY = 'devdesigner:access-policy';
/** Marks a `@CallerScoped` route a project-scoped API token may still call (it narrows its own result). */
export const PROJECT_TOKEN_OK_KEY = 'devdesigner:project-token-ok';
/** Routes that hand out credentials (share URLs): browser sessions only, never API tokens. */
export const SESSION_ONLY_KEY = 'devdesigner:session-only';

/** What the guard resolved for this request. */
export interface ResolvedProjectAccess {
  projectId: string;
  accessLevel: AccessLevel;
}

export type RequestWithProjectAccess = Request & { projectAccess?: ResolvedProjectAccess };
