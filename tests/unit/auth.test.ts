import { describe, expect, it, vi } from 'vitest';
import type { AuthContext, AuthedRequest } from '../../src/server/auth.ts';
import { requireRole, requireSsoForPrivileged } from '../../src/server/auth.ts';
import {
  ASSIGNABLE_ROLE_CODES,
  hasAdminRole,
  validateSuperAdminMutation,
} from '../../src/shared/roles.ts';

function createMockRes() {
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

function makeAuth(overrides?: Partial<AuthContext>): AuthContext {
  return {
    userAccountId: 'ua-1',
    memberId: 'mem-1',
    username: 'admin',
    email: 'admin@example.com',
    fullNameEn: 'Admin',
    fullNameTa: null,
    avatarUrl: null,
    preferredLanguage: 'en',
    roles: ['admin', 'member'],
    authMethod: 'sso',
    ...overrides,
  };
}

describe('auth & SSO middleware', () => {
  it('enforces requireRole based on authenticated roles', () => {
    const middleware = requireRole('admin', 'treasurer');

    const resUnauth = createMockRes();
    const nextUnauth = vi.fn();
    middleware({} as AuthedRequest, resUnauth, nextUnauth);
    expect(resUnauth.statusCode).toBe(401);
    expect(nextUnauth).not.toHaveBeenCalled();

    const resForbidden = createMockRes();
    const nextForbidden = vi.fn();
    middleware({ auth: makeAuth({ roles: ['member'] }) } as AuthedRequest, resForbidden, nextForbidden);
    expect(resForbidden.statusCode).toBe(403);
    expect(nextForbidden).not.toHaveBeenCalled();

    const resOk = createMockRes();
    const nextOk = vi.fn();
    middleware({ auth: makeAuth({ roles: ['treasurer'] }) } as AuthedRequest, resOk, nextOk);
    expect(nextOk).toHaveBeenCalledOnce();
  });

  it('requires Google SSO for privileged mutations and blocks password sessions', () => {
    const resUnauth = createMockRes();
    const nextUnauth = vi.fn();
    requireSsoForPrivileged({} as AuthedRequest, resUnauth, nextUnauth);
    expect(resUnauth.statusCode).toBe(401);
    expect(nextUnauth).not.toHaveBeenCalled();

    const resPassword = createMockRes();
    const nextPassword = vi.fn();
    requireSsoForPrivileged(
      { auth: makeAuth({ authMethod: 'password', roles: ['admin', 'committee_member'] }) } as AuthedRequest,
      resPassword,
      nextPassword
    );
    expect(resPassword.statusCode).toBe(403);
    expect(resPassword.body).toMatchObject({ code: 'SSO_REQUIRED' });
    expect(nextPassword).not.toHaveBeenCalled();

    const resPasswordSuperAdmin = createMockRes();
    const nextPasswordSuperAdmin = vi.fn();
    requireSsoForPrivileged(
      { auth: makeAuth({ authMethod: 'password', roles: ['super_admin'] }) } as AuthedRequest,
      resPasswordSuperAdmin,
      nextPasswordSuperAdmin
    );
    expect(resPasswordSuperAdmin.statusCode).toBe(403);
    expect(resPasswordSuperAdmin.body).toMatchObject({ code: 'SSO_REQUIRED' });
    expect(nextPasswordSuperAdmin).not.toHaveBeenCalled();

    const resSso = createMockRes();
    const nextSso = vi.fn();
    requireSsoForPrivileged(
      { auth: makeAuth({ authMethod: 'sso', roles: ['committee_member'] }) } as AuthedRequest,
      resSso,
      nextSso
    );
    expect(nextSso).toHaveBeenCalledOnce();
  });

  it('grants super_admin all admin privileges while excluding super_admin from assignable roles', () => {
    const adminOnlyMiddleware = requireRole('admin');
    const resSuperAdmin = createMockRes();
    const nextSuperAdmin = vi.fn();
    adminOnlyMiddleware(
      { auth: makeAuth({ roles: ['super_admin'] }) } as AuthedRequest,
      resSuperAdmin,
      nextSuperAdmin
    );
    expect(nextSuperAdmin).toHaveBeenCalledOnce();

    const treasuryMiddleware = requireRole('admin', 'treasurer', 'auditor');
    const resTreasury = createMockRes();
    const nextTreasury = vi.fn();
    treasuryMiddleware(
      { auth: makeAuth({ roles: ['super_admin'] }) } as AuthedRequest,
      resTreasury,
      nextTreasury
    );
    expect(nextTreasury).toHaveBeenCalledOnce();

    const committeeOnlyMiddleware = requireRole('committee_member');
    const resNotCommittee = createMockRes();
    const nextNotCommittee = vi.fn();
    committeeOnlyMiddleware(
      { auth: makeAuth({ roles: ['super_admin'] }) } as AuthedRequest,
      resNotCommittee,
      nextNotCommittee
    );
    expect(resNotCommittee.statusCode).toBe(403);
    expect(nextNotCommittee).not.toHaveBeenCalled();

    expect(hasAdminRole(['super_admin'])).toBe(true);
    expect(hasAdminRole(['admin'])).toBe(true);
    expect(hasAdminRole(['committee_member'])).toBe(false);
    expect(ASSIGNABLE_ROLE_CODES as readonly string[]).not.toContain('super_admin');
  });

  it('enforces validateSuperAdminMutation rules so only super_admin can self-update and super_admin cannot be assigned', () => {
    // 1. Admin (and any non-super_admin) is blocked from modifying a super_admin across all 4 actions
    for (const action of ['member_patch', 'account_update', 'roles_update', 'reset_token'] as const) {
      const blockedForAdmin = validateSuperAdminMutation({
        action,
        targetIsSuperAdmin: true,
        targetMemberId: 'sa-member-1',
        actorMemberId: 'admin-member-2',
        actorRoles: ['admin', 'member'],
        requestedStatus: 'active',
        requestedRoles: ['member'],
      });
      expect(blockedForAdmin.allowed).toBe(false);
      if (!blockedForAdmin.allowed) {
        expect(blockedForAdmin.status).toBe(403);
      }
    }

    // 2. Even another hypothetical super_admin actor ID cannot mutate a different super_admin target
    const blockedDifferentActor = validateSuperAdminMutation({
      action: 'member_patch',
      targetIsSuperAdmin: true,
      targetMemberId: 'sa-member-1',
      actorMemberId: 'other-member-9',
      actorRoles: ['super_admin'],
    });
    expect(blockedDifferentActor.allowed).toBe(false);

    // 3. Regular admin cannot assign 'super_admin' role to any user
    const blockedAssignment = validateSuperAdminMutation({
      action: 'roles_update',
      targetIsSuperAdmin: false,
      targetMemberId: 'regular-member-3',
      actorMemberId: 'admin-member-2',
      actorRoles: ['admin'],
      requestedRoles: ['admin', 'super_admin'],
    });
    expect(blockedAssignment.allowed).toBe(false);
    if (!blockedAssignment.allowed) {
      expect(blockedAssignment.status).toBe(403);
    }

    // 4. Super_admin can update themselves across member/account/roles/reset_token while staying active
    for (const action of ['member_patch', 'account_update', 'roles_update', 'reset_token'] as const) {
      const allowedSelf = validateSuperAdminMutation({
        action,
        targetIsSuperAdmin: true,
        targetMemberId: 'sa-member-1',
        actorMemberId: 'sa-member-1',
        actorRoles: ['super_admin', 'member'],
        requestedStatus: 'active',
        requestedRoles: ['member'],
      });
      expect(allowedSelf).toEqual({ allowed: true });
    }

    // 5. Super_admin cannot deactivate or disable themselves
    const blockedSelfInactive = validateSuperAdminMutation({
      action: 'member_patch',
      targetIsSuperAdmin: true,
      targetMemberId: 'sa-member-1',
      actorMemberId: 'sa-member-1',
      actorRoles: ['super_admin'],
      requestedStatus: 'inactive',
    });
    expect(blockedSelfInactive.allowed).toBe(false);

    const blockedSelfDisabled = validateSuperAdminMutation({
      action: 'account_update',
      targetIsSuperAdmin: true,
      targetMemberId: 'sa-member-1',
      actorMemberId: 'sa-member-1',
      actorRoles: ['super_admin'],
      requestedStatus: 'disabled',
    });
    expect(blockedSelfDisabled.allowed).toBe(false);
  });
});
