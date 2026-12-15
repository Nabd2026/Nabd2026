export const ROLES = ['ADMIN', 'OPERATOR', 'VIEWER'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'connections:read', 'connections:manage', 'conversations:read', 'conversations:write', 'pii:read', 'messages:export',
  'rules:read', 'rules:write', 'rules:activate', 'radar:draft', 'radar:activate', 'automation:write',
  'outbound:enable', 'outbound:approve', 'ai:configure', 'notifications:manage', 'analytics:read',
  'audit:read', 'users:manage', 'settings:write', 'data:delete', 'backup:manage', 'system:monitor',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const VIEWER: readonly Permission[] = ['connections:read', 'conversations:read', 'rules:read', 'analytics:read', 'system:monitor'];
const OPERATOR: readonly Permission[] = [...VIEWER, 'conversations:write', 'pii:read', 'rules:write', 'radar:draft', 'notifications:manage'];

/** Deny by default. Activation, outbound, AI config, users and destructive operations stay ADMIN-only. */
const GRANTS: Record<Role, readonly Permission[]> = { ADMIN: PERMISSIONS, OPERATOR, VIEWER };

export const can = (role: Role, perm: Permission): boolean => GRANTS[role].includes(perm);

export class ForbiddenError extends Error {
  constructor(role: string, perm: string) { super(`Forbidden: ${role} lacks ${perm}`); this.name = 'ForbiddenError'; }
}
export function assertCan(role: Role, perm: Permission): void {
  if (!can(role, perm)) throw new ForbiddenError(role, perm);
}

/** Every query/job/event must carry a tenant and compare it here (defense in depth next to Postgres RLS). */
export const sameTenant = (actorTenantId: string, resourceTenantId: string | null | undefined): boolean =>
  actorTenantId.length > 0 && actorTenantId === resourceTenantId;
