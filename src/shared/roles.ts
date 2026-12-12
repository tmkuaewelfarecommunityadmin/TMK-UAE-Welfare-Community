export type RoleCode =
  | 'super_admin'
  | 'admin'
  | 'committee_member'
  | 'treasurer'
  | 'member'
  | 'auditor';

/**
 * Assignable roles displayed in Member & Role Management UI and accepted by
 * role assignment endpoints. `super_admin` is intentionally excluded because it
 * is reserved exclusively for the initial owner account and cannot be assigned.
 */
export const ASSIGNABLE_ROLE_CODES = [
  'admin',
  'committee_member',
  'treasurer',
  'member',
  'auditor',
] as const;

export type AssignableRoleCode = (typeof ASSIGNABLE_ROLE_CODES)[number];

export function hasAdminRole(roles: readonly string[]): boolean {
  return roles.includes('admin') || roles.includes('super_admin');
}

export function isSuperAdminRole(roles: readonly string[]): boolean {
  return roles.includes('super_admin');
}

export interface SuperAdminGuardInput {
  action: 'member_patch' | 'account_update' | 'roles_update' | 'reset_token';
  targetIsSuperAdmin: boolean;
  targetMemberId: string;
  actorMemberId: string | null;
  actorRoles: readonly string[];
  requestedStatus?: string;
  requestedRoles?: readonly string[];
}

export function validateSuperAdminMutation(
  input: SuperAdminGuardInput
): { allowed: true } | { allowed: false; status: 403; error: string } {
  const isSelfSuperAdmin =
    input.targetIsSuperAdmin &&
    input.actorRoles.includes('super_admin') &&
    Boolean(input.actorMemberId) &&
    input.actorMemberId === input.targetMemberId;

  if (input.action === 'roles_update') {
    if (input.targetIsSuperAdmin && !isSelfSuperAdmin) {
      return {
        allowed: false,
        status: 403,
        error: 'Forbidden: Super Admin user roles cannot be modified by another user.',
      };
    }
    if (!input.targetIsSuperAdmin && input.requestedRoles?.includes('super_admin')) {
      return {
        allowed: false,
        status: 403,
        error: 'Forbidden: The Super Admin role cannot be assigned to any user.',
      };
    }
    return { allowed: true };
  }

  if (input.targetIsSuperAdmin) {
    if (!isSelfSuperAdmin) {
      if (input.action === 'account_update') {
        return {
          allowed: false,
          status: 403,
          error: 'Forbidden: Super Admin account can only be updated by themselves.',
        };
      }
      if (input.action === 'reset_token') {
        return {
          allowed: false,
          status: 403,
          error: 'Forbidden: Super Admin password reset token cannot be issued by another user.',
        };
      }
      return {
        allowed: false,
        status: 403,
        error: 'Forbidden: Super Admin user can only be modified by themselves.',
      };
    }
    if (input.requestedStatus === 'inactive' || input.requestedStatus === 'disabled') {
      return {
        allowed: false,
        status: 403,
        error: 'Super Admin user cannot be deactivated or disabled.',
      };
    }
  }

  return { allowed: true };
}
