import { beforeEach, describe, expect, it, vi } from 'vitest';

const verifyIdTokenMock = vi.fn();
const ensureReferenceDataMock = vi.fn(async () => {});
const recordAuditMock = vi.fn(async () => {});

let selectResultsQueue: unknown[][] = [];
let updateReturningQueue: unknown[][] = [];

vi.mock('../../src/lib/firebase-admin.ts', () => ({
  FIREBASE_PROJECT_ID: 'welfare-community-app',
  adminAuth: {
    verifyIdToken: verifyIdTokenMock,
  },
}));

vi.mock('../../src/server/seed.ts', () => ({
  INITIAL_OWNER_EMAIL: 'owner@example.com',
  DEFAULT_ADMIN_USERNAME: 'vault_owner',
  getInitialOwnerEmail: () => 'owner@example.com',
  getConfiguredAdminUsername: () => 'vault_owner',
  ensureReferenceData: ensureReferenceDataMock,
}));

vi.mock('../../src/server/audit.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/server/audit.ts')>();
  return {
    ...actual,
    recordAudit: recordAuditMock,
  };
});

vi.mock('../../src/db/index.ts', () => {
  const nextSelect = () => (selectResultsQueue.shift() ?? []) as unknown[];
  const nextUpdate = () => (updateReturningQueue.shift() ?? []) as unknown[];

  const selectChain = () => ({
    from: () => ({
      where: () => ({
        limit: async () => nextSelect(),
      }),
      innerJoin: () => ({
        where: async () => nextSelect(),
      }),
    }),
  });

  const updateChain = () => ({
    set: () => ({
      where: () => ({
        returning: async () => nextUpdate(),
      }),
    }),
  });

  const transactionMock = async (fn: (tx: any) => Promise<any>) => {
    const tx = {
      execute: async () => ({ rows: [] }),
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => nextSelect(),
          }),
          innerJoin: () => ({
            where: () => ({
              limit: async () => nextSelect(),
            }),
          }),
        }),
      }),
    };
    return fn(tx);
  };

  return {
    db: {
      select: selectChain,
      update: updateChain,
      transaction: transactionMock,
    },
  };
});

describe('resolveAuthFromToken security gates (AUTH-006 / RBAC-005 / SEC-004)', () => {
  beforeEach(() => {
    verifyIdTokenMock.mockReset();
    recordAuditMock.mockReset();
    ensureReferenceDataMock.mockClear();
    selectResultsQueue = [];
    updateReturningQueue = [];
  });

  it('enforces Firebase project aud/iss binding and revocation checking on verifyIdToken', async () => {
    const { resolveAuthFromToken } = await import('../../src/server/auth.ts');

    // Case 1: Wrong audience / issuer rejected even if Firebase signature verified
    verifyIdTokenMock.mockResolvedValueOnce({
      uid: 'fb-uid-wrong-aud',
      email: 'owner@example.com',
      email_verified: true,
      aud: 'other-firebase-project',
      iss: 'https://securetoken.google.com/other-firebase-project',
      auth_time: Math.floor(Date.now() / 1000),
    });

    const wrongProjectRes = await resolveAuthFromToken('foreign-project-token');
    expect(verifyIdTokenMock).toHaveBeenCalledWith('foreign-project-token', true);
    expect(wrongProjectRes).toEqual({
      error: 'Unauthorized: Invalid authentication token.',
      status: 401,
    });

    // Case 2: Revoked Firebase ID token rejected with 401 (never falls back to checkRevoked=false)
    verifyIdTokenMock.mockRejectedValueOnce(
      Object.assign(new Error('ID token has been revoked'), { code: 'auth/id-token-revoked' })
    );
    const revokedRes = await resolveAuthFromToken('revoked-token');
    expect(verifyIdTokenMock).toHaveBeenCalledTimes(2);
    expect(revokedRes).toEqual({
      error: 'Unauthorized: Invalid authentication token.',
      status: 401,
    });

    // Case 3: Identity Toolkit ADC unavailable (auth/internal-error) falls back to checkRevoked=false cryptographic check + aud/iss
    verifyIdTokenMock
      .mockRejectedValueOnce(
        Object.assign(new Error('Identity Toolkit disabled in host project'), {
          code: 'auth/internal-error',
        })
      )
      .mockResolvedValueOnce({
        uid: 'fb-uid-fallback',
        email: 'member@example.com',
        email_verified: true,
        aud: 'welfare-community-app',
        iss: 'https://securetoken.google.com/welfare-community-app',
        auth_time: Math.floor(Date.now() / 1000),
      });
    selectResultsQueue = [
      [
        {
          id: 'ua-fallback',
          memberId: 'm-fallback',
          username: 'fb_member',
          recoveryEmail: 'member@example.com',
          status: 'active',
          preferredLanguage: 'en',
        },
      ],
      [{ id: 'm-fallback', fullNameEn: 'Fallback Member', fullNameTa: null, email: 'member@example.com' }],
      [{ code: 'member' }],
    ];
    const fallbackRes = await resolveAuthFromToken('valid-token-no-toolkit-iam');
    expect(verifyIdTokenMock).toHaveBeenNthCalledWith(3, 'valid-token-no-toolkit-iam', true);
    expect(verifyIdTokenMock).toHaveBeenNthCalledWith(4, 'valid-token-no-toolkit-iam', false);
    expect('error' in fallbackRes).toBe(false);
    if (!('error' in fallbackRes)) {
      expect(fallbackRes.authMethod).toBe('sso');
      expect(fallbackRes.username).toBe('fb_member');
    }
  });

  it('rejects Firebase SSO linking when email_verified is false (AUTH-006)', async () => {
    const { resolveAuthFromToken } = await import('../../src/server/auth.ts');

    verifyIdTokenMock.mockResolvedValue({
      uid: 'fb-uid-unverified',
      email: 'owner@example.com',
      email_verified: false,
      aud: 'welfare-community-app',
      iss: 'https://securetoken.google.com/welfare-community-app',
      auth_time: Math.floor(Date.now() / 1000),
    });

    // Query by authUserId -> not found; since email_verified is false, recovery/owner lookup must NOT run
    selectResultsQueue = [[]];

    const result = await resolveAuthFromToken('firebase-id-token-unverified');
    expect(result).toMatchObject({ status: 403 });
    expect('error' in result && result.error).toMatch(/unverified|not provisioned/i);
    expect(recordAuditMock).not.toHaveBeenCalled();
  });

  it('links recovery email when email_verified is true and rejects disabled accounts', async () => {
    const { resolveAuthFromToken } = await import('../../src/server/auth.ts');

    // Case 1: Disabled account rejected with 403
    verifyIdTokenMock.mockResolvedValue({
      uid: 'fb-uid-disabled',
      email: 'member@example.com',
      email_verified: true,
      aud: 'welfare-community-app',
      iss: 'https://securetoken.google.com/welfare-community-app',
      auth_time: Math.floor(Date.now() / 1000),
    });
    selectResultsQueue = [
      [
        {
          id: 'ua-disabled',
          memberId: 'm-1',
          username: 'disabled_user',
          recoveryEmail: 'member@example.com',
          status: 'disabled',
          preferredLanguage: 'en',
        },
      ],
    ];
    const disabledRes = await resolveAuthFromToken('firebase-token-disabled');
    expect(disabledRes).toEqual({
      error: 'Access denied: Account is disabled.',
      status: 403,
    });

    // Case 2: Valid verified Firebase SSO token populates authTime and records linking audit
    verifyIdTokenMock.mockResolvedValue({
      uid: 'fb-uid-fresh',
      email: 'committee@example.com',
      email_verified: true,
      aud: 'welfare-community-app',
      iss: 'https://securetoken.google.com/welfare-community-app',
      name: 'Committee User',
      auth_time: 1733400000,
    });
    selectResultsQueue = [
      [], // authUserId lookup
      [
        {
          id: 'ua-committee',
          memberId: 'm-committee',
          username: 'committee1',
          recoveryEmail: 'committee@example.com',
          authUserId: null,
          status: 'active',
          preferredLanguage: 'en',
        },
      ], // recoveryEmail lookup
      [{ id: 'm-committee', fullNameEn: 'Committee User', fullNameTa: null, email: 'committee@example.com' }], // member lookup
      [{ code: 'committee_member' }, { code: 'member' }], // roles lookup
    ];
    updateReturningQueue = [
      [
        {
          id: 'ua-committee',
          memberId: 'm-committee',
          username: 'committee1',
          recoveryEmail: 'committee@example.com',
          authUserId: 'fb-uid-fresh',
          status: 'active',
          preferredLanguage: 'en',
        },
      ],
    ];

    const okRes = await resolveAuthFromToken('firebase-token-verified');
    expect('error' in okRes).toBe(false);
    if (!('error' in okRes)) {
      expect(okRes.authMethod).toBe('sso');
      expect(okRes.authTime).toBe(1733400000);
      expect(okRes.roles).toEqual(['committee_member', 'member']);
    }
    expect(recordAuditMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'sso_account_linked', entityId: 'ua-committee' })
    );
  });

  it('blocks provisionInitialOwner when an administrator role already exists (one-time bootstrap lock)', async () => {
    const { provisionInitialOwner } = await import('../../src/server/auth.ts');

    selectResultsQueue = [
      [], // authUserId lookup -> not found
      [{ memberId: 'existing-admin-member' }], // admin role already exists!
    ];

    await expect(
      provisionInitialOwner('new-firebase-uid', 'owner@example.com', 'Owner')
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('rejects password session tokens when tokenVersion does not match DB (RBAC-005 / AUTH-010)', async () => {
    const { signSessionToken } = await import('../../src/server/crypto.ts');
    const { resolveAuthFromToken } = await import('../../src/server/auth.ts');

    const staleToken = signSessionToken('ua-1', 'alice', 3600, 1);
    selectResultsQueue = [
      [
        {
          id: 'ua-1',
          memberId: 'm-1',
          username: 'alice',
          status: 'active',
          tokenVersion: 2,
        },
      ],
    ];

    const res = await resolveAuthFromToken(staleToken);
    expect(res).toEqual({
      error: 'Unauthorized: Session expired after credential update.',
      status: 401,
    });
  });
});
