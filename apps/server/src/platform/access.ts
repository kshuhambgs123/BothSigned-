import { createParamDecorator, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import type { Role } from './database.js';

export interface DeveloperPrincipal {
  kind: 'developer';
  organizationId: string;
  developerId: string;
  role: Role;
}
export interface AgentPrincipal {
  kind: 'agent';
  organizationId: string;
  agentId: string;
  keyId: string;
}
export type Principal = DeveloperPrincipal | AgentPrincipal;
export type AuthenticatedRequest = Request & { principal?: Principal };

const ROLE_PERMISSIONS = {
  owner: [
    'organization:read',
    'access:evaluate',
    'agents:manage',
    'domains:manage',
    'grants:manage',
    // Includes reading what tasks contain.
    'tasks:manage',
    // Includes reading and deleting the contents of records.
    'records:manage',
    'records:review',
    'audit:read',
    'developers:manage',
    // Policies limit what admins can grant, so only owners may change them.
    'policies:manage',
  ],
  admin: [
    'organization:read',
    'access:evaluate',
    'agents:manage',
    'domains:manage',
    'grants:manage',
    'tasks:manage',
    'records:manage',
    'records:review',
    'audit:read',
  ],
  // Also for services that only ask for decisions. A member sees only records that name them as a
  // reviewer.
  member: ['organization:read', 'access:evaluate', 'records:review'],
} as const satisfies Record<Role, readonly string[]>;
export type Permission = (typeof ROLE_PERMISSIONS)['owner'][number];

export const hasPermission = (role: Role, permission: Permission): boolean =>
  (ROLE_PERMISSIONS[role] as readonly Permission[]).includes(permission);

/** Who may call a route. A route without one of these decorators is refused to everyone. */
export type AccessRule =
  { allow: 'public' } | { allow: 'agent' } | { allow: 'developer'; permission: Permission };
export const ACCESS_RULE = 'access-rule';

export const Public = () => SetMetadata(ACCESS_RULE, { allow: 'public' } satisfies AccessRule);
export const AgentOnly = () => SetMetadata(ACCESS_RULE, { allow: 'agent' } satisfies AccessRule);
export const Allow = (permission: Permission) =>
  SetMetadata(ACCESS_RULE, { allow: 'developer', permission } satisfies AccessRule);

/** The caller, as established by the access guard. */
export const Caller = createParamDecorator((_data, context) => {
  const { principal } = context.switchToHttp().getRequest<AuthenticatedRequest>();
  if (!principal) throw new Error('This route has no authenticated caller');
  return principal;
});
