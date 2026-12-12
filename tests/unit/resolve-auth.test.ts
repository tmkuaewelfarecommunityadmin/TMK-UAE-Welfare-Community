import { beforeEach, describe, expect, it, vi } from 'vitest';

const verifyGoogleIdTokenMock = vi.fn();
const ensureReferenceDataMock = vi.fn(async () => {});
const recordAuditMock = vi.fn(async () => {});

let selectResultsQueue: unknown[][] = [];
let updateReturningQueue: unknown[][] = [];

vi.mock('../../src/lib/google-auth.ts', () => ({
  GOOGLE_CLIENT_ID: '187598253016-test.apps.googleusercontent.com',
  verifyGoogleIdToken: verifyGoogleIdTokenMock,
}));

vi.mock('../../src/server/seed.ts', () => ({
  INITIAL_OWNER_EMAIL: 'owner@example.com',
  INITIAL_SUPER_ADMIN_EMAIL: 'superowner@example.com',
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
      where: () => {
        const resPromise = Promise.resolve(undefined);
        return Object.assign(resPromise, {
          returning: async () => nextUpdate(),
        });
      },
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

describe('Google Auth & Session Security Gates (google-auth-library / RBAC-005 / SEC-004)', () => {
  beforeEach(() => {
    verifyGoogleIdTokenMock.mockReset();
    recordAuditMock.mockReset();
    ensureReferenceDataMock.mockClear();
    selectResultsQueue = [];
    updateReturningQueue = [];
  });

  it('rejects invalid Google ID credentials and unverified emails cleanly', async () => {
    const { authenticateGoogleCredential } = await import('../../src/server/auth.ts');

    verifyGoogleIdTokenMock.mockRejectedValueOnce(new Error('Wrong audience'));
    const invalidRes = await authenticateGoogleCredential('bad-google-jwt');
    expect(verifyGoogleIdTokenMock).toHaveBeenCalledWith('bad-google-jwt');
    expect(invalidRes).toEqual({
      error: 'Unauthorized: Invalid Google authentication credential.',
      status: 401,
    });

    verifyGoogleIdTokenMock.mockResolvedValueOnce({
      sub: '110169484474386276334',
      email: 'owner@example.com',
      email_verified: false,
      aud: '187598253016-test.apps.googleusercontent.com',
      iss: 'https://accounts.google.com',
      auth_time: Math.floor(Date.now() / 1000),
    });
    selectResultsQueue = [[]];
    const unverifiedRes = await authenticateGoogleCredential('unverified-google-jwt');
    expect(unverifiedRes).toMatchObject({ status: 403 });
    expect('error' in unverifiedRes && unverifiedRes.error).toMatch(/unverified|not provisioned/i);
    expect(recordAuditMock).not.toHaveBeenCalled();
  });

  it('links verified recovery emails, migrates legacy UIDs safely, rejects disabled accounts, and mints sso session tokens', async () => {
    const { authenticateGoogleCredential, resolveAuthFromToken } = await import('../../src/server/auth.ts');

    // Case 1: Disabled account rejected with 403
    verifyGoogleIdTokenMock.mockResolvedValueOnce({
      sub: '110169484474386276335',
      email: 'member@example.com',
      email_verified: true,
      aud: '187598253016-test.apps.googleusercontent.com',
      iss: 'https://accounts.google.com',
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
    const disabledRes = await authenticateGoogleCredential('disabled-google-jwt');
    expect(disabledRes).toEqual({
      error: 'Access denied: Account is disabled.',
      status: 403,
    });

    // Case 2: Valid verified Google SSO migrates legacy non-numeric UID & returns signed sso vwcf token
    verifyGoogleIdTokenMock.mockResolvedValueOnce({
      sub: '110169484474386276999',
      email: 'committee@example.com',
      email_verified: true,
      aud: '187598253016-test.apps.googleusercontent.com',
      iss: 'https://accounts.google.com',
      name: 'Committee User',
      auth_time: 1733400000,
    });
    selectResultsQueue = [
      [], // authUserId (Google sub) lookup
      [
        {
          id: 'ua-committee',
          memberId: 'm-committee',
          username: 'committee1',
          recoveryEmail: 'committee@example.com',
          authUserId: 'legacyFirebaseUid28CharsXyz',
          status: 'active',
          tokenVersion: 3,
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
          authUserId: '110169484474386276999',
          status: 'active',
          tokenVersion: 3,
          preferredLanguage: 'en',
        },
      ],
    ];

    const okRes = await authenticateGoogleCredential('valid-google-jwt');
    expect('error' in okRes).toBe(false);
    if (!('error' in okRes)) {
      expect(okRes.token.startsWith('vwcf.')).toBe(true);
      expect(okRes.user.authMethod).toBe('sso');
      expect(okRes.user.roles).toEqual(['committee_member', 'member']);

      // Verify returned vwcf. sso token resolves with authMethod === 'sso' and matches DB tokenVersion 3
      selectResultsQueue = [
        [
          {
            id: 'ua-committee',
            memberId: 'm-committee',
            username: 'committee1',
            recoveryEmail: 'committee@example.com',
            status: 'active',
            tokenVersion: 3,
            preferredLanguage: 'en',
          },
        ],
        [{ id: 'm-committee', fullNameEn: 'Committee User', fullNameTa: null, email: 'committee@example.com' }],
        [{ code: 'committee_member' }, { code: 'member' }],
      ];
      const verifiedSession = await resolveAuthFromToken(okRes.token);
      expect('error' in verifiedSession).toBe(false);
      if (!('error' in verifiedSession)) {
        expect(verifiedSession.authMethod).toBe('sso');
        expect(verifiedSession.roles).toEqual(['committee_member', 'member']);
      }
    }
    expect(recordAuditMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'sso_account_linked', entityId: 'ua-committee' })
    );

    // Case 3: Rejects account already linked to a different Google numeric sub
    verifyGoogleIdTokenMock.mockResolvedValueOnce({
      sub: '110169484474386279999',
      email: 'committee@example.com',
      email_verified: true,
      aud: '187598253016-test.apps.googleusercontent.com',
      iss: 'https://accounts.google.com',
    });
    selectResultsQueue = [
      [],
      [
        {
          id: 'ua-committee',
          memberId: 'm-committee',
          username: 'committee1',
          recoveryEmail: 'committee@example.com',
          authUserId: '110169484474386276999',
          status: 'active',
          tokenVersion: 3,
        },
      ],
    ];
    const conflictRes = await authenticateGoogleCredential('different-google-sub-jwt');
    expect(conflictRes).toEqual({
      error: 'Account is already linked to a different Google identity.',
      status: 403,
    });
  });

  it('blocks provisionInitialOwner when an administrator role already exists (one-time bootstrap lock)', async () => {
    const { provisionInitialOwner } = await import('../../src/server/auth.ts');

    selectResultsQueue = [
      [], // authUserId lookup -> not found
      [{ memberId: 'existing-admin-member' }], // admin role already exists!
    ];

    await expect(
      provisionInitialOwner('110169484474386270001', 'owner@example.com', 'Owner')
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('rejects non-vwcf bearer tokens and stale tokenVersion sessions for both password and SSO tokens', async () => {
    const { signSessionToken } = await import('../../src/server/crypto.ts');
    const { resolveAuthFromToken } = await import('../../src/server/auth.ts');

    const rawExternal = await resolveAuthFromToken('eyJhbGciOiJSUzI1NiJ9.fake.sig');
    expect(rawExternal).toEqual({
      error: 'Unauthorized: Invalid authentication token.',
      status: 401,
    });

    const staleSsoToken = signSessionToken('ua-1', 'alice', 3600, 1, 'sso');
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

    const res = await resolveAuthFromToken(staleSsoToken);
    expect(res).toEqual({
      error: 'Unauthorized: Session expired after credential update.',
      status: 401,
    });
  });
});
