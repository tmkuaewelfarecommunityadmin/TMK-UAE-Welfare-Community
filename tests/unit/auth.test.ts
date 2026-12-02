import { describe, expect, it, vi } from 'vitest';
import type { AuthContext, AuthedRequest } from '../../src/server/auth.ts';
import { requireRole, requireSsoForPrivileged } from '../../src/server/auth.ts';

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

    const resSso = createMockRes();
    const nextSso = vi.fn();
    requireSsoForPrivileged(
      { auth: makeAuth({ authMethod: 'sso', roles: ['committee_member'] }) } as AuthedRequest,
      resSso,
      nextSso
    );
    expect(nextSso).toHaveBeenCalledOnce();
  });
});
