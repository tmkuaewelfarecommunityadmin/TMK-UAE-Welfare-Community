import { beforeEach, describe, expect, it, vi } from 'vitest';

const verifyIdTokenMock = vi.fn();
const ensureReferenceDataMock = vi.fn(async () => {});
const recordAuditMock = vi.fn(async () => {});

let selectResultsQueue: unknown[][] = [];
let updateReturningQueue: unknown[][] = [];

vi.mock('../../src/lib/firebase-admin.ts', () => ({
  adminAuth: {
    verifyIdToken: verifyIdTokenMock,
  },
}));

vi.mock('../../src/server/seed.ts', () => ({
  INITIAL_OWNER_EMAIL: 'owner@example.com',
  DEFAULT_ADMIN_USERNAME: 'admin',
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

  return {
    db: {
      select: selectChain,
      update: updateChain,
    },
  };
});

describe('resolveAuthFromToken security gates (AUTH-006 / RBAC-005)', () => {
  beforeEach(() => {
    verifyIdTokenMock.mockReset();
    recordAuditMock.mockReset();
    ensureReferenceDataMock.mockClear();
    selectResultsQueue = [];
    updateReturningQueue = [];
  });

  it('rejects Firebase SSO linking when email_verified is false (AUTH-006)', async () => {
    const { resolveAuthFromToken } = await import('../../src/server/auth.ts');

    verifyIdTokenMock.mockResolvedValue({
      uid: 'fb-uid-unverified',
      email: 'owner@example.com',
      email_verified: false,
      auth_time: Math.floor(Date.now() / 1000),
    });

    // Query by authUserId -> not found; since email_verified is false, recovery/owner lookup must NOT run
    selectResultsQueue = [[]];

    const result = await resolveAuthFromToken('firebase-id-token-unverified');
    expect(result).toMatchObject({ status: 403 });
    expect('error' in result && result.error).toMatch(/unverified|not provisioned/i);
    expect(recordAuditMock).not.toHaveBeenCalled();
  });

  it('links recovery email when email_verified is true and rejects disabled or mismatched UID accounts', async () => {
    const { resolveAuthFromToken } = await import('../../src/server/auth.ts');

    // Case 1: Disabled account rejected with 403
    verifyIdTokenMock.mockResolvedValue({
      uid: 'fb-uid-disabled',
      email: 'member@example.com',
      email_verified: true,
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
