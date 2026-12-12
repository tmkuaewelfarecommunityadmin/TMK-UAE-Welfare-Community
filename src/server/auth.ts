import type { NextFunction, Request, Response } from 'express';
import { eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { memberRoles, members, roles, userAccounts } from '../db/schema.ts';
import { verifyGoogleIdToken } from '../lib/google-auth.ts';
import { recordAudit } from './audit.ts';
import { signSessionToken, verifySessionToken } from './crypto.ts';
import {
  DEFAULT_ADMIN_USERNAME,
  ensureReferenceData,
  getConfiguredAdminUsername,
  getInitialOwnerEmail,
  INITIAL_OWNER_EMAIL,
  INITIAL_SUPER_ADMIN_EMAIL,
} from './seed.ts';
import type { RoleCode } from '../shared/roles.ts';

export type { RoleCode };

export interface AuthContext {
  userAccountId: string;
  memberId: string | null;
  username: string;
  email: string | null;
  fullNameEn: string;
  fullNameTa: string | null;
  avatarUrl: string | null;
  preferredLanguage: 'en' | 'ta';
  roles: RoleCode[];
  authMethod: 'sso' | 'password';
  authTime?: number;
}

export interface AuthedRequest extends Request {
  auth?: AuthContext;
}

const GOOGLE_SUB_REGEX = /^\d{15,30}$/;

async function loadRolesForMember(memberId: string | null): Promise<RoleCode[]> {
  if (!memberId) return [];
  const rows = await db
    .select({ code: roles.code })
    .from(memberRoles)
    .innerJoin(roles, eq(memberRoles.roleId, roles.id))
    .where(eq(memberRoles.memberId, memberId));
  return rows.map((r) => r.code as RoleCode);
}

export async function verifyGoogleSsoToken(idToken: string) {
  return verifyGoogleIdToken(idToken);
}

export async function provisionInitialOwner(
  googleSub: string,
  email: string,
  displayName?: string
): Promise<string> {
  const adminUsername = (
    typeof getConfiguredAdminUsername === 'function'
      ? getConfiguredAdminUsername()
      : DEFAULT_ADMIN_USERNAME
  )
    .trim()
    .toLowerCase();

  if (!adminUsername) {
    throw Object.assign(
      new Error('Initial administrator username is not configured.'),
      { statusCode: 403 }
    );
  }

  const normalizedEmail = email.trim().toLowerCase();

  return await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(914202)`);

    const existingBySub = await tx
      .select()
      .from(userAccounts)
      .where(eq(userAccounts.authUserId, googleSub))
      .limit(1);
    if (existingBySub.length > 0) {
      return existingBySub[0].id;
    }

    // One-time lock: if ANY administrator role assignment already exists, block re-provisioning.
    const existingAdminRole = await tx
      .select({ memberId: memberRoles.memberId })
      .from(memberRoles)
      .innerJoin(roles, eq(memberRoles.roleId, roles.id))
      .where(eq(roles.code, 'admin'))
      .limit(1);
    if (existingAdminRole.length > 0) {
      throw Object.assign(
        new Error('Initial administrator has already been provisioned.'),
        { statusCode: 403 }
      );
    }

    const [existingAccountByUsername] = await tx
      .select()
      .from(userAccounts)
      .where(sql`LOWER(${userAccounts.username}) = ${adminUsername}`)
      .limit(1);
    if (existingAccountByUsername) {
      throw Object.assign(
        new Error('Initial administrator account already exists.'),
        { statusCode: 403 }
      );
    }

    const [createdMember] = await tx
      .insert(members)
      .values({
        memberNumber: 'M-0001',
        fullNameEn: displayName || 'Village Fund Administrator',
        fullNameTa: 'கிராம நல நிதி நிர்வாகி',
        email: normalizedEmail,
        contributionFrequency: 'monthly',
        expectedContributionAmount: '500.00',
        expectedContributionCurrency: 'INR',
        status: 'active',
      })
      .onConflictDoNothing({ target: members.memberNumber })
      .returning();

    if (!createdMember) {
      throw Object.assign(
        new Error('Initial administrator member record already exists.'),
        { statusCode: 403 }
      );
    }

    const [createdAccount] = await tx
      .insert(userAccounts)
      .values({
        memberId: createdMember.id,
        authUserId: googleSub,
        username: adminUsername,
        recoveryEmail: normalizedEmail,
        status: 'active',
        lastLoginAt: new Date(),
      })
      .onConflictDoNothing({ target: userAccounts.username })
      .returning();

    if (!createdAccount) {
      throw Object.assign(
        new Error('Initial administrator account conflict detected.'),
        { statusCode: 403 }
      );
    }

    const bootstrapRoleCodes: RoleCode[] = ['admin', 'member'];
    const isInitialSuperAdmin = normalizedEmail === INITIAL_SUPER_ADMIN_EMAIL;
    const assignedRoleCodes: RoleCode[] = isInitialSuperAdmin
      ? ['super_admin', ...bootstrapRoleCodes]
      : bootstrapRoleCodes;
    const roleRows = await tx.select().from(roles);
    for (const r of roleRows) {
      if (!assignedRoleCodes.includes(r.code as RoleCode)) continue;
      await tx
        .insert(memberRoles)
        .values({
          memberId: createdMember.id,
          roleId: r.id,
          assignedBy: createdAccount.id,
        })
        .onConflictDoNothing();
    }

    await recordAudit(tx, {
      actorUserId: createdAccount.id,
      actorMemberId: createdMember.id,
      actorUsername: createdAccount.username,
      actorRoleCodes: assignedRoleCodes,
      entityType: 'user_account',
      entityId: createdAccount.id,
      action: 'owner_bootstrap_provisioned',
      newValues: {
        username: adminUsername,
        memberNumber: 'M-0001',
        roles: assignedRoleCodes,
      },
    });

    return createdAccount.id;
  });
}

export function canLinkVerifiedGoogleEmail(decoded: {
  email?: string | null;
  email_verified?: boolean;
}): boolean {
  return Boolean(decoded.email && decoded.email_verified === true);
}

export async function authenticateGoogleCredential(
  credential: string
): Promise<{ token: string; user: AuthContext } | { error: string; status: number }> {
  await ensureReferenceData();

  let decoded;
  try {
    decoded = await verifyGoogleSsoToken(credential);
  } catch {
    return { error: 'Unauthorized: Invalid Google authentication credential.', status: 401 };
  }

  let [account] = await db
    .select()
    .from(userAccounts)
    .where(eq(userAccounts.authUserId, decoded.sub))
    .limit(1);

  const ownerEmail = (
    typeof getInitialOwnerEmail === 'function' ? getInitialOwnerEmail() : INITIAL_OWNER_EMAIL
  )
    .trim()
    .toLowerCase();

  if (!account && canLinkVerifiedGoogleEmail(decoded)) {
    const normalizedEmail = decoded.email.trim().toLowerCase();
    const [matchedByRecovery] = await db
      .select()
      .from(userAccounts)
      .where(sql`LOWER(${userAccounts.recoveryEmail}) = ${normalizedEmail}`)
      .limit(1);

    if (matchedByRecovery) {
      if (
        matchedByRecovery.authUserId &&
        matchedByRecovery.authUserId !== decoded.sub &&
        GOOGLE_SUB_REGEX.test(matchedByRecovery.authUserId)
      ) {
        return {
          error: 'Account is already linked to a different Google identity.',
          status: 403,
        };
      }
      const migratedLegacyUid = Boolean(
        matchedByRecovery.authUserId && !GOOGLE_SUB_REGEX.test(matchedByRecovery.authUserId)
      );
      const [updated] = await db
        .update(userAccounts)
        .set({ authUserId: decoded.sub, lastLoginAt: new Date(), updatedAt: new Date() })
        .where(eq(userAccounts.id, matchedByRecovery.id))
        .returning();
      account = updated;
      await recordAudit(db, {
        actorUserId: updated.id,
        actorMemberId: updated.memberId,
        actorUsername: updated.username,
        actorRoleCodes: ['sso'],
        entityType: 'user_account',
        entityId: updated.id,
        action: 'sso_account_linked',
        newValues: { linkedByVerifiedEmail: true, migratedLegacyUid },
      });
    } else if (ownerEmail && normalizedEmail === ownerEmail) {
      try {
        const newId = await provisionInitialOwner(decoded.sub, normalizedEmail, decoded.name);
        const [ownerAccount] = await db
          .select()
          .from(userAccounts)
          .where(eq(userAccounts.id, newId))
          .limit(1);
        account = ownerAccount;
      } catch (err: any) {
        return {
          error: err?.message || 'Initial administrator provisioning blocked.',
          status: err?.statusCode || 403,
        };
      }
    }
  }

  if (!account) {
    return {
      error:
        'Account not provisioned or email unverified. Public registration is disabled; contact your Village Fund Administrator.',
      status: 403,
    };
  }

  if (account.status !== 'active') {
    return { error: 'Access denied: Account is disabled.', status: 403 };
  }

  await db
    .update(userAccounts)
    .set({ lastLoginAt: new Date(), updatedAt: new Date() })
    .where(eq(userAccounts.id, account.id));

  if (
    canLinkVerifiedGoogleEmail(decoded) &&
    decoded.email.trim().toLowerCase() === INITIAL_SUPER_ADMIN_EMAIL &&
    account.memberId
  ) {
    const [superAdminRole] = await db
      .select()
      .from(roles)
      .where(eq(roles.code, 'super_admin'))
      .limit(1);
    if (superAdminRole) {
      await db
        .insert(memberRoles)
        .values({
          memberId: account.memberId,
          roleId: superAdminRole.id,
          assignedBy: account.id,
        })
        .onConflictDoNothing();
    }
  }

  const member = account.memberId
    ? (await db.select().from(members).where(eq(members.id, account.memberId)).limit(1))[0]
    : undefined;
  const assignedRoles = await loadRolesForMember(account.memberId);
  const token = signSessionToken(
    account.id,
    account.username,
    60 * 60 * 12,
    account.tokenVersion ?? 1,
    'sso'
  );

  return {
    token,
    user: {
      userAccountId: account.id,
      memberId: account.memberId,
      username: account.username,
      email: account.recoveryEmail || member?.email || decoded.email || null,
      fullNameEn: member?.fullNameEn || decoded.name || account.username,
      fullNameTa: member?.fullNameTa || null,
      avatarUrl: account.avatarDataUrl || null,
      preferredLanguage: account.preferredLanguage === 'ta' ? 'ta' : 'en',
      roles: assignedRoles,
      authMethod: 'sso',
      authTime: decoded.auth_time,
    },
  };
}

export async function resolveAuthFromToken(
  token: string
): Promise<AuthContext | { error: string; status: number }> {
  await ensureReferenceData();

  if (!token.startsWith('vwcf.')) {
    return { error: 'Unauthorized: Invalid authentication token.', status: 401 };
  }

  const payload = verifySessionToken(token);
  if (!payload) {
    return { error: 'Unauthorized: Invalid or expired session token.', status: 401 };
  }

  const [account] = await db
    .select()
    .from(userAccounts)
    .where(eq(userAccounts.id, payload.userId))
    .limit(1);
  if (!account) {
    return { error: 'Unauthorized: Account not found.', status: 401 };
  }
  if (account.status !== 'active') {
    return { error: 'Access denied: Account is disabled.', status: 403 };
  }
  if ((account.tokenVersion ?? 1) !== payload.ver) {
    return { error: 'Unauthorized: Session expired after credential update.', status: 401 };
  }

  const member = account.memberId
    ? (await db.select().from(members).where(eq(members.id, account.memberId)).limit(1))[0]
    : undefined;
  const assignedRoles = await loadRolesForMember(account.memberId);

  return {
    userAccountId: account.id,
    memberId: account.memberId,
    username: account.username,
    email: account.recoveryEmail || member?.email || null,
    fullNameEn: member?.fullNameEn || account.username,
    fullNameTa: member?.fullNameTa || null,
    avatarUrl: account.avatarDataUrl || null,
    preferredLanguage: account.preferredLanguage === 'ta' ? 'ta' : 'en',
    roles: assignedRoles,
    authMethod: payload.authMethod === 'sso' ? 'sso' : 'password',
    authTime: payload.iat,
  };
}

export async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Unauthorized: Missing bearer token.' });
    }
    const token = authHeader.slice('Bearer '.length).trim();
    const result = await resolveAuthFromToken(token);
    if ('error' in result) {
      return res.status(result.status).json({ error: result.error });
    }
    req.auth = result;
    next();
  } catch (error) {
    console.error('Authentication error:', error);
    return res.status(500).json({ error: 'Authentication verification failed.' });
  }
}

export function requireRole(...allowedRoles: RoleCode[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.auth) {
      return res.status(401).json({ error: 'Unauthorized.' });
    }
    const hasRole = req.auth.roles.some(
      (r) => allowedRoles.includes(r) || (r === 'super_admin' && allowedRoles.includes('admin'))
    );
    if (!hasRole) {
      return res.status(403).json({ error: 'Forbidden: Insufficient role privileges.' });
    }
    next();
  };
}

export function requireSsoForPrivileged(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.auth) {
    return res.status(401).json({ error: 'Unauthorized.' });
  }
  const isSuperAdmin = req.auth.roles.includes('super_admin');
  if (req.auth.authMethod !== 'sso' && !isSuperAdmin) {
    return res.status(403).json({
      error:
        'Forbidden: Approval and privileged actions require signing in with Google SSO.',
      code: 'SSO_REQUIRED',
    });
  }
  next();
}
