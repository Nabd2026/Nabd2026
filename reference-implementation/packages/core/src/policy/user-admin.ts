import type { Role } from './rbac.ts';

export type UserAdminAction = 'DEACTIVATE' | 'CHANGE_ROLE' | 'RESET_PASSWORD';
export type UserChangeDenied = 'SELF_DEACTIVATION' | 'SELF_DEMOTION' | 'LAST_ADMIN' | 'TARGET_INACTIVE';

/** Guards that keep a tenant administrable: nobody locks themselves out, and the last active ADMIN can never be removed or demoted. */
export function checkUserChange(i: { actorId: string; targetId: string; targetRole: Role; targetActive: boolean; action: UserAdminAction; newRole?: Role; activeAdmins: number }): { ok: true } | { ok: false; reason: UserChangeDenied } {
  if (!i.targetActive && i.action !== 'DEACTIVATE') return { ok: false, reason: 'TARGET_INACTIVE' };
  const self = i.actorId === i.targetId;
  if (i.action === 'DEACTIVATE' && self) return { ok: false, reason: 'SELF_DEACTIVATION' };
  if (i.action === 'CHANGE_ROLE' && self && i.newRole !== i.targetRole) return { ok: false, reason: 'SELF_DEMOTION' };
  const removesAdmin = i.targetRole === 'ADMIN' && i.targetActive && (i.action === 'DEACTIVATE' || (i.action === 'CHANGE_ROLE' && i.newRole !== 'ADMIN'));
  if (removesAdmin && i.activeAdmins <= 1) return { ok: false, reason: 'LAST_ADMIN' };
  return { ok: true };
}
