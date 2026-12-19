import crypto from 'crypto';
import express from 'express';
import { and, asc, desc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  approvalEligibleMembers,
  approvalRounds,
  assistanceApprovals,
  assistanceReasons,
  assistanceRequests,
  attachments,
  auditLogs,
  contributionDues,
  fundAccounts,
  fundTransactions,
  ledgerEntries,
  memberRoles,
  members,
  monthlyUaeSettlements,
  notifications,
  paymentSubmissions,
  pushSubscriptions,
  roles,
  siteSettings,
  streets,
  userAccounts,
} from '../db/schema.ts';
import { recordAudit } from './audit.ts';
import {
  getPublicVapidKey,
  sendWebPushToUsers,
  validatePushSubscriptionPayload,
} from './push.ts';
import {
  authenticateGoogleCredential,
  requireAuth,
  requireRole,
  requireSsoForPrivileged,
  verifyGoogleSsoToken,
  type AuthedRequest,
  type RoleCode,
} from './auth.ts';
import {
  generateRandomToken,
  generateSecureResetToken,
  hashPassword,
  sha256Hex,
  signSessionToken,
  timingSafeEqualHex,
  verifyPassword,
} from './crypto.ts';
import {
  fromMinorUnits,
  getAccountBalances,
  postBalancedTransaction,
  toMinorUnits,
} from './ledger.ts';
import {
  assertSafeWebhookDestination,
  checkDistributedRateLimit,
  getTrustedClientIp,
  validateSafeOutboundWebhookUrl,
} from './rateLimit.ts';
import {
  ensureReferenceData,
  getConfiguredAdminUsername,
  getInitialOwnerEmail,
  isPredictableAdminUsername,
} from './seed.ts';
import { GOOGLE_CLIENT_ID } from '../lib/google-auth.ts';
import {
  ASSIGNABLE_ROLE_CODES,
  hasAdminRole,
  validateSuperAdminMutation,
} from '../shared/roles.ts';
import {
  buildRequestNumberFromDateAndSequence,
  formatAssistanceRequestNumber,
  getUtcDatePrefix,
} from '../shared/assistanceNumber.ts';
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  ALLOWED_VOICE_MIME_TYPES,
  detectBinaryMimeType,
  sanitizeUploadFileName,
  validateAttachmentPayload,
  validateAvatarDataUrl,
  validateSlideImageUrl,
  validateVoiceAttachmentPayload,
} from './upload.ts';
import {
  deleteObjectFromGcs,
  downloadBufferFromGcs,
  isGcsEnabled,
  uploadBufferToGcs,
} from './gcs.ts';

const DEFAULT_AED_TO_INR_REPORTING_RATE = 22.5;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function getClientIp(req: express.Request): string {
  return getTrustedClientIp(req);
}

function isValidEmail(email: string): boolean {
  return EMAIL_REGEX.test(email);
}

function signWebhookPayload(secret: string, bodyJson: string): {
  timestamp: string;
  nonce: string;
  signature: string;
} {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = crypto.randomBytes(12).toString('hex');
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${nonce}.${bodyJson}`)
    .digest('hex');
  return { timestamp, nonce, signature };
}

function isValidCurrency(c: unknown): c is 'INR' | 'AED' {
  return c === 'INR' || c === 'AED';
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isValidUuid(val: unknown): val is string {
  return typeof val === 'string' && UUID_REGEX.test(val.trim());
}

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
function isValidIsoDate(val: unknown): val is string {
  return typeof val === 'string' && ISO_DATE_REGEX.test(val.trim());
}

function sanitizeCsvCell(val: unknown): string {
  const s = val == null ? '' : String(val);
  const neutralized = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

type DbExecutor = Pick<typeof db, 'select' | 'insert'>;

async function memberHasSuperAdminRole(
  executor: Pick<typeof db, 'select'>,
  memberId: string
): Promise<boolean> {
  const [roleHit] = await executor
    .select({ memberId: memberRoles.memberId })
    .from(memberRoles)
    .innerJoin(roles, eq(memberRoles.roleId, roles.id))
    .where(and(eq(memberRoles.memberId, memberId), eq(roles.code, 'super_admin')))
    .limit(1);
  return Boolean(roleHit);
}

async function generateNextAssistanceRequestNumber(
  tx: { execute: (query: any) => Promise<{ rows: Array<Record<string, any>> }> },
  now: Date = new Date()
): Promise<string> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(914210)`);
  const datePrefix = getUtcDatePrefix(now);
  const pattern = `^${datePrefix}[0-9]{6}$`;
  const seqRes = await tx.execute(sql`
    SELECT COALESCE(MAX(SUBSTRING(request_number FROM 9 FOR 6)::int), 0) AS max_seq
    FROM assistance_requests
    WHERE request_number ~ ${pattern}
  `);
  const maxSeq = Number(seqRes.rows[0]?.max_seq ?? 0);
  return formatAssistanceRequestNumber(datePrefix, maxSeq + 1);
}

async function insertAttachmentRecord(
  tx: Pick<typeof db, 'insert'>,
  params: {
    entityType: string;
    entityId: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    fileDataBase64: string;
    uploadedByUserId?: string | null;
    uploadedKeysTracker?: string[];
  }
): Promise<{ id: string; storageObjectKey: string | null }> {
  let storageObjectKey: string | null = null;
  let storedBase64: string | null = params.fileDataBase64;

  if (isGcsEnabled()) {
    const objectPath = `${params.entityType}/${params.entityId}/${crypto.randomUUID()}-${sanitizeUploadFileName(params.fileName)}`;
    await uploadBufferToGcs({
      buffer: Buffer.from(params.fileDataBase64, 'base64'),
      destinationPath: objectPath,
      contentType: params.mimeType,
    });
    storageObjectKey = objectPath;
    if (params.uploadedKeysTracker) {
      params.uploadedKeysTracker.push(objectPath);
    }
    storedBase64 = null;
  }

  const [inserted] = await tx
    .insert(attachments)
    .values({
      entityType: params.entityType,
      entityId: params.entityId,
      fileName: params.fileName,
      mimeType: params.mimeType,
      sizeBytes: params.sizeBytes,
      fileDataBase64: storedBase64,
      storageObjectKey,
      uploadedByUserId: params.uploadedByUserId ?? null,
    })
    .returning({
      id: attachments.id,
      storageObjectKey: attachments.storageObjectKey,
    });

  return inserted;
}

interface NotificationDispatchResult {
  recipientUserIds: string[];
  titleEn: string;
  messageEn: string;
}

async function notifyCommitteeMembers(
  tx: DbExecutor,
  params: {
    type: 'assistance_triggered' | 'assistance_approved' | 'assistance_rejected';
    assistanceRequestId: string;
    requestNumber: string;
    beneficiaryNameEn: string;
    requestedAmount: string;
    currencyCode: string;
    requestType: 'normal' | 'emergency';
  }
): Promise<NotificationDispatchResult> {
  const recipients = await tx
    .select({
      userId: userAccounts.id,
      memberId: userAccounts.memberId,
    })
    .from(userAccounts)
    .innerJoin(members, eq(userAccounts.memberId, members.id))
    .innerJoin(memberRoles, eq(memberRoles.memberId, members.id))
    .innerJoin(roles, eq(memberRoles.roleId, roles.id))
    .where(
      and(
        eq(roles.code, 'committee_member'),
        eq(members.status, 'active'),
        eq(userAccounts.status, 'active')
      )
    );

  const uniqueRecipients = new Map<string, string | null>();
  for (const r of recipients) {
    if (!uniqueRecipients.has(r.userId)) {
      uniqueRecipients.set(r.userId, r.memberId);
    }
  }

  let titleEn: string;
  let titleTa: string;
  let messageEn: string;
  let messageTa: string;

  if (params.type === 'assistance_triggered') {
    const isEmerg = params.requestType === 'emergency';
    titleEn = isEmerg
      ? `Emergency Assistance Triggered · ${params.requestNumber}`
      : `New Assistance Request · ${params.requestNumber}`;
    titleTa = isEmerg
      ? `அவசர உதவி கோரிக்கை · ${params.requestNumber}`
      : `புதிய உதவி கோரிக்கை · ${params.requestNumber}`;
    messageEn = `${params.beneficiaryNameEn} requested ${params.currencyCode} ${params.requestedAmount}. Committee review is open.`;
    messageTa = `${params.beneficiaryNameEn} — ${params.currencyCode} ${params.requestedAmount} உதவி கோரப்பட்டுள்ளது.`;
  } else if (params.type === 'assistance_approved') {
    titleEn = `Assistance Approved · ${params.requestNumber}`;
    titleTa = `உதவி கோரிக்கை அங்கீகரிக்கப்பட்டது · ${params.requestNumber}`;
    messageEn = `${params.beneficiaryNameEn} (${params.currencyCode} ${params.requestedAmount}) reached committee approval threshold.`;
    messageTa = `${params.beneficiaryNameEn} (${params.currencyCode} ${params.requestedAmount}) குழு ஒப்புதலைப் பெற்றது.`;
  } else {
    titleEn = `Assistance Rejected · ${params.requestNumber}`;
    titleTa = `உதவி கோரிக்கை நிராகரிக்கப்பட்டது · ${params.requestNumber}`;
    messageEn = `${params.beneficiaryNameEn} (${params.currencyCode} ${params.requestedAmount}) was rejected by committee vote.`;
    messageTa = `${params.beneficiaryNameEn} (${params.currencyCode} ${params.requestedAmount}) குழு வாக்களிப்பால் நிராகரிக்கப்பட்டது.`;
  }

  if (uniqueRecipients.size === 0) {
    return { recipientUserIds: [], titleEn, messageEn };
  }

  await tx.insert(notifications).values(
    Array.from(uniqueRecipients.entries()).map(([recipientUserId, recipientMemberId]) => ({
      recipientUserId,
      recipientMemberId,
      type: params.type,
      entityType: 'assistance_request',
      entityId: params.assistanceRequestId,
      requestNumber: params.requestNumber,
      titleEn,
      titleTa,
      messageEn,
      messageTa,
    }))
  );

  return {
    recipientUserIds: Array.from(uniqueRecipients.keys()),
    titleEn,
    messageEn,
  };
}

async function notifyTreasurers(
  tx: DbExecutor,
  params: {
    type: 'assistance_payout_ready' | 'all_payouts_completed';
    assistanceRequestId: string;
    requestNumber: string;
    beneficiaryNameEn: string;
    amount: string;
    currencyCode: string;
  }
): Promise<NotificationDispatchResult> {
  const recipients = await tx
    .select({
      userId: userAccounts.id,
      memberId: userAccounts.memberId,
    })
    .from(userAccounts)
    .innerJoin(members, eq(userAccounts.memberId, members.id))
    .innerJoin(memberRoles, eq(memberRoles.memberId, members.id))
    .innerJoin(roles, eq(memberRoles.roleId, roles.id))
    .where(
      and(
        eq(roles.code, 'treasurer'),
        eq(members.status, 'active'),
        eq(userAccounts.status, 'active')
      )
    );

  const uniqueRecipients = new Map<string, string | null>();
  for (const r of recipients) {
    if (!uniqueRecipients.has(r.userId)) {
      uniqueRecipients.set(r.userId, r.memberId);
    }
  }

  let titleEn: string;
  let titleTa: string;
  let messageEn: string;
  let messageTa: string;

  if (params.type === 'assistance_payout_ready') {
    titleEn = `Payout Ready · ${params.requestNumber}`;
    titleTa = `பட்டுவாடா தயார் · ${params.requestNumber}`;
    messageEn = `${params.beneficiaryNameEn} (${params.currencyCode} ${params.amount}) is approved and ready for treasurer payout.`;
    messageTa = `${params.beneficiaryNameEn} (${params.currencyCode} ${params.amount}) குழு ஒப்புதல் பெற்றது. பட்டுவாடா வழங்கலாம்.`;
  } else {
    titleEn = 'All Assistance Payouts Completed';
    titleTa = 'அனைத்து உதவி பட்டுவாடாக்களும் முடிந்தன';
    messageEn = `${params.requestNumber} (${params.currencyCode} ${params.amount}) was paid out. All approved assistance requests are now settled.`;
    messageTa = `${params.requestNumber} (${params.currencyCode} ${params.amount}) வழங்கப்பட்டது. ஒப்புதல் பெற்ற அனைத்து உதவி கோரிக்கைகளும் செலுத்தப்பட்டன.`;
  }

  if (uniqueRecipients.size === 0) {
    return { recipientUserIds: [], titleEn, messageEn };
  }

  await tx.insert(notifications).values(
    Array.from(uniqueRecipients.entries()).map(([recipientUserId, recipientMemberId]) => ({
      recipientUserId,
      recipientMemberId,
      type: params.type,
      entityType: 'assistance_payout',
      entityId: params.assistanceRequestId,
      requestNumber: params.requestNumber,
      titleEn,
      titleTa,
      messageEn,
      messageTa,
    }))
  );

  return {
    recipientUserIds: Array.from(uniqueRecipients.keys()),
    titleEn,
    messageEn,
  };
}

export function createApiRouter(): express.Router {
  const router = express.Router();

  router.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  router.get('/health/ready', async (_req, res) => {
    try {
      await db.execute(sql`SELECT 1`);
      res.json({
        ok: true,
        db: 'connected',
        env: process.env.APP_ENV || process.env.NODE_ENV || 'development',
      });
    } catch (error) {
      console.error('Database readiness check failed:', error);
      res.status(503).json({
        ok: false,
        db: 'disconnected',
      });
    }
  });

  // ============================================================================
  // 1. AUTHENTICATION, FIRST-RUN ADMIN SETUP & PASSWORD LIFECYCLE
  // ============================================================================
  router.get('/auth/setup-status', async (_req, res) => {
    try {
      await ensureReferenceData();
      const envPasswordConfigured = Boolean((process.env.SEED_ADMIN_PASSWORD || '').trim());
      const adminUsername = getConfiguredAdminUsername();
      const bootstrapTokenConfigured = (process.env.BOOTSTRAP_SETUP_TOKEN || '').trim().length >= 24;
      const ownerEmail = getInitialOwnerEmail();

      if (envPasswordConfigured || !adminUsername || (!bootstrapTokenConfigured && !ownerEmail)) {
        return res.json({ requiresAdminSetup: false });
      }

      const [existingInitializedAdmin] = await db
        .select({ id: userAccounts.id })
        .from(userAccounts)
        .innerJoin(memberRoles, eq(userAccounts.memberId, memberRoles.memberId))
        .innerJoin(roles, eq(memberRoles.roleId, roles.id))
        .where(
          and(
            eq(roles.code, 'admin'),
            sql`(${userAccounts.passwordHash} IS NOT NULL OR ${userAccounts.authUserId} IS NOT NULL)`
          )
        )
        .limit(1);

      if (existingInitializedAdmin) {
        return res.json({ requiresAdminSetup: false });
      }

      const [unclaimedAdmin] = await db
        .select({
          id: userAccounts.id,
          hasPassword: sql<boolean>`${userAccounts.passwordHash} IS NOT NULL`,
          hasGoogleLink: sql<boolean>`${userAccounts.authUserId} IS NOT NULL`,
        })
        .from(userAccounts)
        .where(sql`LOWER(${userAccounts.username}) = ${adminUsername}`)
        .limit(1);

      return res.json({
        requiresAdminSetup: Boolean(
          unclaimedAdmin && !unclaimedAdmin.hasPassword && !unclaimedAdmin.hasGoogleLink
        ),
        requiresBootstrapToken: bootstrapTokenConfigured,
      });
    } catch (error) {
      console.error('Setup status check failed:', error);
      return res.status(500).json({ error: 'Failed to verify setup status.' });
    }
  });

  router.post('/auth/setup-admin', async (req, res) => {
    try {
      const ip = getClientIp(req);
      if (
        !(await checkDistributedRateLimit('setup-admin:global', 15, 15 * 60_000)) ||
        !(await checkDistributedRateLimit(`setup-admin:${ip}`, 10, 15 * 60_000))
      ) {
        return res.status(429).json({ error: 'Too many setup attempts. Please wait and retry.' });
      }
      if ((process.env.SEED_ADMIN_PASSWORD || '').trim()) {
        return res.status(409).json({
          error: 'Initial admin setup is disabled because SEED_ADMIN_PASSWORD is configured.',
        });
      }

      const adminUsername = getConfiguredAdminUsername();
      if (!adminUsername) {
        return res.status(403).json({ error: 'Initial administrator setup is not configured.' });
      }
      const appEnv = (process.env.APP_ENV || '').trim().toLowerCase();
      if ((appEnv === 'prod' || appEnv === 'stage') && isPredictableAdminUsername(adminUsername)) {
        return res.status(403).json({
          error: 'Initial administrator username cannot use a predictable default.',
        });
      }

      const expectedBootstrapToken = (process.env.BOOTSTRAP_SETUP_TOKEN || '').trim();
      const providedBootstrapToken = String(
        req.headers['x-bootstrap-token'] || req.body?.setupToken || ''
      ).trim();
      const hasValidBootstrapToken =
        expectedBootstrapToken.length >= 24 &&
        providedBootstrapToken.length >= 24 &&
        timingSafeEqualHex(sha256Hex(providedBootstrapToken), sha256Hex(expectedBootstrapToken));

      let hasValidOwnerSso = false;
      const authHeader = req.headers.authorization;
      const ownerEmail = getInitialOwnerEmail();
      if (!hasValidBootstrapToken && authHeader && authHeader.startsWith('Bearer ') && ownerEmail) {
        try {
          const decoded = await verifyGoogleSsoToken(authHeader.slice('Bearer '.length).trim());
          hasValidOwnerSso = Boolean(
            decoded.email_verified === true &&
              decoded.email &&
              decoded.email.trim().toLowerCase() === ownerEmail
          );
        } catch {
          hasValidOwnerSso = false;
        }
      }

      if (!hasValidBootstrapToken && !hasValidOwnerSso) {
        return res.status(401).json({
          error: 'First-run administrator setup requires a valid bootstrap token or verified owner SSO.',
        });
      }

      await ensureReferenceData();

      const newPassword = String(req.body?.newPassword || req.body?.password || '');
      const recoveryEmail = String(req.body?.recoveryEmail || '').trim().toLowerCase() || null;
      if (newPassword.length < 8 || newPassword.length > 128) {
        return res.status(400).json({ error: 'Admin password must be 8 to 128 characters.' });
      }
      if (recoveryEmail && !isValidEmail(recoveryEmail)) {
        return res.status(400).json({ error: 'Please provide a valid recovery email address.' });
      }

      const claimed = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(914203)`);

        const initializedAdmin = await tx.execute(sql`
          SELECT ua.id
          FROM user_accounts ua
          INNER JOIN member_roles mr ON mr.member_id = ua.member_id
          INNER JOIN roles r ON r.id = mr.role_id
          WHERE r.code = 'admin'
            AND (ua.password_hash IS NOT NULL OR ua.auth_user_id IS NOT NULL)
          LIMIT 1
        `);
        if (initializedAdmin.rows.length > 0) {
          throw Object.assign(new Error('Initial administrator has already been initialized.'), {
            statusCode: 409,
          });
        }

        const locked = await tx.execute(
          sql`SELECT id, member_id, username, password_hash, auth_user_id, recovery_email, token_version FROM user_accounts WHERE LOWER(username) = ${adminUsername} FOR UPDATE`
        );
        const row = locked.rows[0] as Record<string, any> | undefined;
        if (!row) {
          throw Object.assign(new Error('Initial admin record unavailable.'), { statusCode: 404 });
        }
        if (row.password_hash || row.auth_user_id) {
          throw Object.assign(new Error('Initial admin password has already been claimed.'), {
            statusCode: 409,
          });
        }

        const nextRecovery = row.recovery_email || recoveryEmail;
        const nextTokenVersion = Number(row.token_version ?? 1) + 1;
        await tx
          .update(userAccounts)
          .set({
            passwordHash: hashPassword(newPassword),
            recoveryEmail: nextRecovery,
            tokenVersion: nextTokenVersion,
            updatedAt: new Date(),
          })
          .where(eq(userAccounts.id, row.id));

        if (row.member_id && recoveryEmail) {
          await tx
            .update(members)
            .set({ email: recoveryEmail, updatedAt: new Date() })
            .where(and(eq(members.id, row.member_id), sql`${members.email} IS NULL`));
        }

        await recordAudit(tx, {
          actorUserId: row.id,
          actorMemberId: row.member_id,
          actorUsername: row.username,
          actorRoleCodes: ['admin'],
          entityType: 'user_account',
          entityId: row.id,
          action: 'first_run_admin_password_claimed',
          newValues: {
            hasRecoveryEmail: Boolean(nextRecovery),
            authMode: hasValidOwnerSso ? 'owner_sso' : 'bootstrap_token',
          },
        });

        return {
          id: String(row.id),
          username: String(row.username),
          tokenVersion: nextTokenVersion,
        };
      });

      const token = signSessionToken(
        claimed.id,
        claimed.username,
        60 * 60 * 12,
        claimed.tokenVersion
      );
      return res.json({ ok: true, username: claimed.username, token });
    } catch (error: any) {
      const status = error?.statusCode || 500;
      if (status === 500) console.error('Initial admin setup failed:', error);
      return res
        .status(status)
        .json({ error: error?.message || 'Unable to complete initial admin setup.' });
    }
  });

  router.get('/auth/google-config', (_req, res) => {
    return res.json({ googleClientId: GOOGLE_CLIENT_ID });
  });

  router.post('/auth/google', async (req, res) => {
    try {
      const ip = getClientIp(req);
      if (!(await checkDistributedRateLimit(`google-login:${ip}`, 20, 60_000))) {
        return res.status(429).json({ error: 'Too many login attempts. Please wait a minute.' });
      }
      const credential = String(req.body?.credential || '').trim();
      if (!credential) {
        return res.status(400).json({ error: 'Google ID credential is required.' });
      }
      const result = await authenticateGoogleCredential(credential);
      if ('error' in result) {
        return res.status(result.status).json({ error: result.error });
      }

      await recordAudit(db, {
        actorUserId: result.user.userAccountId,
        actorMemberId: result.user.memberId,
        actorUsername: result.user.username,
        actorRoleCodes: result.user.roles,
        entityType: 'user_account',
        entityId: result.user.userAccountId,
        action: 'user_login',
        newValues: { method: 'sso' },
      });

      return res.json(result);
    } catch (error) {
      console.error('Google authentication failed:', error);
      return res.status(500).json({ error: 'Google authentication failed. Please try again.' });
    }
  });

  router.post('/auth/login', async (req, res) => {
    try {
      const ip = getClientIp(req);
      if (!(await checkDistributedRateLimit(`login:${ip}`, 25, 60_000))) {
        return res.status(429).json({ error: 'Too many login attempts. Please wait a minute.' });
      }
      await ensureReferenceData();

      const username = String(req.body?.username || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      if (!username || !password) {
        return res.status(400).json({ error: 'Username and password are required.' });
      }
      const userRateKey = `login-user:${sha256Hex(username).slice(0, 24)}`;
      if (!(await checkDistributedRateLimit(userRateKey, 10, 60_000))) {
        return res.status(429).json({ error: 'Too many login attempts. Please wait a minute.' });
      }

      const [account] = await db
        .select()
        .from(userAccounts)
        .where(sql`LOWER(${userAccounts.username}) = ${username}`)
        .limit(1);

      if (!account || !account.passwordHash || !verifyPassword(password, account.passwordHash)) {
        // Generic error to prevent username enumeration (TC-AUTH-002 / TC-AUTH-003)
        return res.status(401).json({ error: 'Invalid username or password.' });
      }

      if (account.status !== 'active') {
        return res.status(403).json({ error: 'Account is disabled. Contact your administrator.' });
      }

      await db
        .update(userAccounts)
        .set({ lastLoginAt: new Date(), updatedAt: new Date() })
        .where(eq(userAccounts.id, account.id));

      const token = signSessionToken(
        account.id,
        account.username,
        60 * 60 * 12,
        account.tokenVersion ?? 1,
        'password'
      );
      const roleRows = account.memberId
        ? await db
            .select({ code: roles.code })
            .from(memberRoles)
            .innerJoin(roles, eq(memberRoles.roleId, roles.id))
            .where(eq(memberRoles.memberId, account.memberId))
        : [];
      const member = account.memberId
        ? (await db.select().from(members).where(eq(members.id, account.memberId)).limit(1))[0]
        : undefined;

      await recordAudit(db, {
        actorUserId: account.id,
        actorMemberId: account.memberId,
        actorUsername: account.username,
        actorRoleCodes: roleRows.map((r) => r.code),
        entityType: 'user_account',
        entityId: account.id,
        action: 'user_login',
        newValues: { method: 'password' },
      });

      return res.json({
        token,
        user: {
          userAccountId: account.id,
          memberId: account.memberId,
          username: account.username,
          email: account.recoveryEmail || member?.email || null,
          fullNameEn: member?.fullNameEn || account.username,
          fullNameTa: member?.fullNameTa || null,
          avatarUrl: account.avatarDataUrl || null,
          preferredLanguage: account.preferredLanguage === 'ta' ? 'ta' : 'en',
          roles: roleRows.map((r) => r.code),
        },
      });
    } catch (error) {
      console.error('Login failed:', error);
      return res.status(500).json({ error: 'Authentication failed. Please try again.' });
    }
  });

  router.post('/auth/forgot-password', async (req, res) => {
    try {
      const ip = getClientIp(req);
      if (!(await checkDistributedRateLimit(`forgot-ip:${ip}`, 10, 15 * 60_000))) {
        return res.status(429).json({ error: 'Too many requests. Please try again later.' });
      }
      const identifier = String(req.body?.identifier || '').trim().toLowerCase();
      if (!identifier) {
        return res.status(400).json({ error: 'Username or recovery email is required.' });
      }
      const identifierRateKey = `forgot-id:${sha256Hex(identifier).slice(0, 24)}`;
      if (!(await checkDistributedRateLimit(identifierRateKey, 3, 15 * 60_000))) {
        return res.status(429).json({ error: 'Too many recovery attempts. Please try again later.' });
      }

      // Always return non-enumerating message (TC-AUTH-006)
      const genericMsg =
        'If an active account matches that username or recovery email, a recovery request has been logged. Contact your Village Fund Administrator for a one-time reset token if email delivery is not configured.';

      const [account] = await db
        .select()
        .from(userAccounts)
        .where(
          sql`LOWER(${userAccounts.username}) = ${identifier} OR LOWER(${userAccounts.recoveryEmail}) = ${identifier}`
        )
        .limit(1);

      if (account && account.status === 'active') {
        const rawReset = generateSecureResetToken('RST');
        const expiresAt = new Date(Date.now() + 30 * 60_000);
        await db
          .update(userAccounts)
          .set({
            resetTokenHash: sha256Hex(rawReset),
            resetTokenExpiresAt: expiresAt,
            updatedAt: new Date(),
          })
          .where(eq(userAccounts.id, account.id));

        let deliveredViaWebhook = false;
        const rawWebhookUrl = (process.env.PASSWORD_RESET_WEBHOOK_URL || '').trim();
        const webhookSecret = (process.env.PASSWORD_RESET_WEBHOOK_SECRET || '').trim();
        let webhookFailure = false;

        if (rawWebhookUrl && account.recoveryEmail) {
          const webhookUrl = validateSafeOutboundWebhookUrl(rawWebhookUrl);
          const safeDest = webhookUrl ? await assertSafeWebhookDestination(webhookUrl) : false;
          if (!webhookUrl || !safeDest || webhookSecret.length < 16) {
            webhookFailure = true;
          } else {
            try {
              const payloadJson = JSON.stringify({
                event: 'password_reset_requested',
                username: account.username,
                recoveryEmail: account.recoveryEmail,
                resetToken: rawReset,
                expiresAt: expiresAt.toISOString(),
              });
              const sig = signWebhookPayload(webhookSecret, payloadJson);
              const resp = await fetch(webhookUrl.toString(), {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'X-VWCF-Timestamp': sig.timestamp,
                  'X-VWCF-Nonce': sig.nonce,
                  'X-VWCF-Signature': `sha256=${sig.signature}`,
                },
                body: payloadJson,
                redirect: 'error',
                signal: AbortSignal.timeout(5000),
              });
              deliveredViaWebhook = resp.ok;
              if (!resp.ok) {
                webhookFailure = true;
              }
            } catch (deliveryErr) {
              webhookFailure = true;
              console.error('Password reset webhook delivery failed:', deliveryErr);
            }
          }
        }

        if (webhookFailure) {
          await db
            .update(userAccounts)
            .set({
              resetTokenHash: null,
              resetTokenExpiresAt: null,
              updatedAt: new Date(),
            })
            .where(eq(userAccounts.id, account.id));
        }

        await recordAudit(db, {
          actorUserId: account.id,
          actorMemberId: account.memberId,
          actorUsername: account.username,
          actorRoleCodes: ['self'],
          entityType: 'user_account',
          entityId: account.id,
          action: webhookFailure ? 'password_reset_delivery_failed' : 'password_reset_requested',
          newValues: {
            hasRecoveryEmail: Boolean(account.recoveryEmail),
            deliveryMode: deliveredViaWebhook
              ? 'webhook'
              : webhookFailure
                ? 'webhook_failed_cleared'
                : 'admin_assisted',
          },
        });
      }

      return res.json({ message: genericMsg });
    } catch (error) {
      console.error('Forgot password error:', error);
      return res.status(500).json({ error: 'Unable to process recovery request.' });
    }
  });

  router.post('/auth/reset-password', async (req, res) => {
    try {
      const ip = getClientIp(req);
      if (!(await checkDistributedRateLimit(`reset-ip:${ip}`, 8, 15 * 60_000))) {
        return res.status(429).json({ error: 'Too many reset attempts. Please try again later.' });
      }

      const username = String(req.body?.username || '').trim().toLowerCase();
      const resetToken = String(req.body?.resetToken || '').trim().toUpperCase();
      const newPassword = String(req.body?.newPassword || '');
      if (!username || !resetToken || newPassword.length < 8 || newPassword.length > 128) {
        return res.status(400).json({
          error: 'Valid username, reset token, and password (8 to 128 chars) are required.',
        });
      }
      const resetUserRateKey = `reset-user:${sha256Hex(username).slice(0, 24)}`;
      if (!(await checkDistributedRateLimit(resetUserRateKey, 5, 15 * 60_000))) {
        return res.status(429).json({ error: 'Too many reset attempts for this account.' });
      }

      const candidateHash = sha256Hex(resetToken);

      const updatedAccount = await db.transaction(async (tx) => {
        const locked = await tx.execute(sql`
          SELECT id, member_id, username, status, auth_user_id, reset_token_hash, reset_token_expires_at, recovery_email
          FROM user_accounts
          WHERE LOWER(username) = ${username}
          FOR UPDATE
        `);
        const row = locked.rows[0] as Record<string, any> | undefined;
        const expiresAt = row?.reset_token_expires_at ? new Date(row.reset_token_expires_at) : null;
        const tokenMatches =
          Boolean(row?.reset_token_hash) &&
          Boolean(expiresAt) &&
          expiresAt!.getTime() >= Date.now() &&
          timingSafeEqualHex(String(row!.reset_token_hash), candidateHash);

        if (!row || row.status !== 'active' || !tokenMatches) {
          throw Object.assign(new Error('Invalid or expired reset token.'), { statusCode: 400 });
        }

        const updatedRows = await tx
          .update(userAccounts)
          .set({
            passwordHash: hashPassword(newPassword),
            resetTokenHash: null,
            resetTokenExpiresAt: null,
            tokenVersion: sql`${userAccounts.tokenVersion} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(userAccounts.id, String(row.id)),
              eq(userAccounts.resetTokenHash, candidateHash),
              sql`${userAccounts.resetTokenExpiresAt} >= NOW()`,
              eq(userAccounts.status, 'active')
            )
          )
          .returning({ id: userAccounts.id });

        if (updatedRows.length !== 1) {
          throw Object.assign(new Error('Invalid or expired reset token.'), { statusCode: 400 });
        }

        await recordAudit(tx, {
          actorUserId: String(row.id),
          actorMemberId: row.member_id ? String(row.member_id) : null,
          actorUsername: String(row.username),
          actorRoleCodes: ['self'],
          entityType: 'user_account',
          entityId: String(row.id),
          action: 'password_reset_completed',
        });

        return {
          id: String(row.id),
          username: String(row.username),
          authUserId: row.auth_user_id ? String(row.auth_user_id) : null,
          recoveryEmail: row.recovery_email ? String(row.recovery_email) : null,
        };
      });

      return res.json({ message: 'Password updated successfully. You may now sign in.' });
    } catch (error: any) {
      const status = error?.statusCode || 500;
      if (status === 500) console.error('Reset password error:', error);
      return res.status(status).json({ error: error?.message || 'Failed to reset password.' });
    }
  });

  router.get('/auth/me', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const auth = req.auth!;
      const [account] = await db
        .select({
          username: userAccounts.username,
          recoveryEmail: userAccounts.recoveryEmail,
          hasPassword: sql<boolean>`${userAccounts.passwordHash} IS NOT NULL`,
          hasGoogleLink: sql<boolean>`${userAccounts.authUserId} IS NOT NULL`,
          avatarUrl: userAccounts.avatarDataUrl,
          preferredLanguage: userAccounts.preferredLanguage,
        })
        .from(userAccounts)
        .where(eq(userAccounts.id, auth.userAccountId))
        .limit(1);

      const member = auth.memberId
        ? (await db.select().from(members).where(eq(members.id, auth.memberId)).limit(1))[0]
        : null;
      return res.json({ user: auth, member, account: account || null });
    } catch (error) {
      console.error('Failed to fetch profile:', error);
      return res.status(500).json({ error: 'Failed to load profile.' });
    }
  });

  router.patch('/auth/profile', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const auth = req.auth!;
      const body = req.body || {};

      const [existingAccount] = await db
        .select()
        .from(userAccounts)
        .where(eq(userAccounts.id, auth.userAccountId))
        .limit(1);
      if (!existingAccount) {
        return res.status(404).json({ error: 'Account not found.' });
      }

      let nextAvatar = existingAccount.avatarDataUrl;
      if (body.avatarDataUrl !== undefined) {
        nextAvatar = validateAvatarDataUrl(body.avatarDataUrl);
      }

      const rawRecoveryEmail =
        body.recoveryEmail !== undefined
          ? String(body.recoveryEmail || '').trim().toLowerCase() || null
          : existingAccount.recoveryEmail;
      if (rawRecoveryEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawRecoveryEmail)) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
      }

      const nextPreferredLanguage: 'en' | 'ta' =
        body.preferredLanguage === 'ta'
          ? 'ta'
          : body.preferredLanguage === 'en'
            ? 'en'
            : existingAccount.preferredLanguage === 'ta'
              ? 'ta'
              : 'en';

      await db.transaction(async (tx) => {
        await tx
          .update(userAccounts)
          .set({
            avatarDataUrl: nextAvatar,
            recoveryEmail: rawRecoveryEmail,
            preferredLanguage: nextPreferredLanguage,
            updatedAt: new Date(),
            updatedBy: auth.userAccountId,
          })
          .where(eq(userAccounts.id, auth.userAccountId));

        if (auth.memberId) {
          const [existingMember] = await tx
            .select()
            .from(members)
            .where(eq(members.id, auth.memberId))
            .limit(1);

          if (existingMember) {
            const fullNameEn =
              body.fullNameEn !== undefined
                ? String(body.fullNameEn || '').trim().slice(0, 120)
                : existingMember.fullNameEn;
            if (!fullNameEn) {
              throw new Error('Full Name (English) is required.');
            }
            const fullNameTa =
              body.fullNameTa !== undefined
                ? String(body.fullNameTa || '').trim().slice(0, 120) || null
                : existingMember.fullNameTa;
            const phoneNumber =
              body.phoneNumber !== undefined
                ? String(body.phoneNumber || '').trim().slice(0, 40) || null
                : existingMember.phoneNumber;
            const streetEn =
              body.streetEn !== undefined
                ? String(body.streetEn || '').trim().slice(0, 120) || null
                : existingMember.streetEn;
            const streetTa =
              body.streetTa !== undefined
                ? String(body.streetTa || '').trim().slice(0, 120) || null
                : existingMember.streetTa;
            const locationEn =
              body.locationEn !== undefined
                ? String(body.locationEn || '').trim().slice(0, 120) || null
                : existingMember.locationEn;
            const locationTa =
              body.locationTa !== undefined
                ? String(body.locationTa || '').trim().slice(0, 120) || null
                : existingMember.locationTa;

            await tx
              .update(members)
              .set({
                fullNameEn,
                fullNameTa,
                phoneNumber,
                email: rawRecoveryEmail ?? existingMember.email,
                streetEn,
                streetTa,
                locationEn,
                locationTa,
                updatedAt: new Date(),
                updatedBy: auth.userAccountId,
              })
              .where(eq(members.id, auth.memberId));
          }
        }

        await recordAudit(tx, {
          actorUserId: auth.userAccountId,
          actorMemberId: auth.memberId,
          actorUsername: auth.username,
          actorRoleCodes: auth.roles,
          entityType: 'user_account',
          entityId: auth.userAccountId,
          action: 'profile_updated',
          newValues: {
            avatarUpdated: body.avatarDataUrl !== undefined,
            hasAvatar: Boolean(nextAvatar),
            recoveryEmail: rawRecoveryEmail,
            preferredLanguage: nextPreferredLanguage,
          },
        });
      });

      return res.json({
        ok: true,
        avatarUrl: nextAvatar,
        preferredLanguage: nextPreferredLanguage,
      });
    } catch (error: any) {
      console.error('Update profile error:', error);
      return res.status(400).json({ error: error.message || 'Failed to update profile.' });
    }
  });

  router.post('/auth/change-password', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const auth = req.auth!;
      if (!(await checkDistributedRateLimit(`change-pwd:${auth.userAccountId}`, 10, 15 * 60_000))) {
        return res.status(429).json({ error: 'Too many password change attempts. Try again later.' });
      }

      const currentPassword = String(req.body?.currentPassword || '');
      const newPassword = String(req.body?.newPassword || '');
      if (newPassword.length < 8 || newPassword.length > 128) {
        return res.status(400).json({ error: 'New password must be 8 to 128 characters.' });
      }

      const [account] = await db
        .select()
        .from(userAccounts)
        .where(eq(userAccounts.id, auth.userAccountId))
        .limit(1);
      if (!account) {
        return res.status(404).json({ error: 'Account not found.' });
      }

      if (account.passwordHash) {
        if (!currentPassword || !verifyPassword(currentPassword, account.passwordHash)) {
          return res.status(401).json({ error: 'Current password is incorrect.' });
        }
        if (currentPassword === newPassword) {
          return res.status(400).json({ error: 'New password must differ from current password.' });
        }
      } else if (auth.authMethod !== 'sso') {
        return res.status(403).json({
          error: 'Setting an initial password requires an authenticated Google SSO session.',
          code: 'SSO_REQUIRED',
        });
      } else {
        const nowSeconds = Math.floor(Date.now() / 1000);
        if (typeof auth.authTime !== 'number' || nowSeconds - auth.authTime > 15 * 60) {
          return res.status(403).json({
            error: 'Please re-authenticate with Google SSO within the last 15 minutes before setting a password.',
            code: 'REAUTH_REQUIRED',
          });
        }
      }

      const nextTokenVersion = (account.tokenVersion ?? 1) + 1;
      await db
        .update(userAccounts)
        .set({
          passwordHash: hashPassword(newPassword),
          tokenVersion: nextTokenVersion,
          updatedAt: new Date(),
          updatedBy: auth.userAccountId,
        })
        .where(eq(userAccounts.id, auth.userAccountId));

      await recordAudit(db, {
        actorUserId: auth.userAccountId,
        actorMemberId: auth.memberId,
        actorUsername: auth.username,
        actorRoleCodes: auth.roles,
        entityType: 'user_account',
        entityId: auth.userAccountId,
        action: 'password_changed',
      });

      const refreshedToken =
        auth.authMethod === 'password'
          ? signSessionToken(account.id, account.username, 60 * 60 * 12, nextTokenVersion)
          : undefined;

      return res.json({ ok: true, ...(refreshedToken ? { token: refreshedToken } : {}) });
    } catch (error) {
      console.error('Change password error:', error);
      return res.status(500).json({ error: 'Failed to change password.' });
    }
  });

  // ============================================================================
  // 1B. NOTIFICATIONS (PRIORITIZING UNREAD ASSISTANCE) & MOBILE WEB PUSH
  // ============================================================================
  router.get(
    '/notifications',
    requireAuth,
    requireRole('committee_member', 'treasurer', 'admin'),
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        if (!(await checkDistributedRateLimit(`notif-list:${auth.userAccountId}`, 120, 5 * 60_000))) {
          return res.status(429).json({ error: 'Too many notification requests. Please wait and retry.' });
        }
        const items = await db
          .select()
          .from(notifications)
          .where(eq(notifications.recipientUserId, auth.userAccountId))
          .orderBy(
            sql`CASE WHEN ${notifications.isRead} = false AND ${notifications.entityType} = 'assistance_request' THEN 0 WHEN ${notifications.isRead} = false THEN 1 ELSE 2 END`,
            desc(notifications.createdAt)
          )
          .limit(50);

        const [unreadRow] = await db
          .select({ count: sql<number>`COUNT(*)::int` })
          .from(notifications)
          .where(
            and(
              eq(notifications.recipientUserId, auth.userAccountId),
              eq(notifications.isRead, false)
            )
          );

        return res.json({
          notifications: items.map((n) => ({
            ...n,
            isPriority: !n.isRead && n.entityType === 'assistance_request',
          })),
          unreadCount: unreadRow?.count ?? 0,
        });
      } catch (error) {
        console.error('Fetch notifications error:', error);
        return res.status(500).json({ error: 'Failed to load notifications.' });
      }
    }
  );

  router.post(
    '/notifications/read-all',
    requireAuth,
    requireRole('committee_member', 'treasurer', 'admin'),
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        if (!(await checkDistributedRateLimit(`notif-read-all:${auth.userAccountId}`, 30, 5 * 60_000))) {
          return res.status(429).json({ error: 'Too many notification updates. Please wait and retry.' });
        }
        await db
          .update(notifications)
          .set({ isRead: true, readAt: new Date() })
          .where(
            and(
              eq(notifications.recipientUserId, auth.userAccountId),
              eq(notifications.isRead, false)
            )
          );
        return res.json({ ok: true });
      } catch (error) {
        console.error('Mark all notifications read error:', error);
        return res.status(500).json({ error: 'Failed to mark notifications as read.' });
      }
    }
  );

  router.post(
    '/notifications/:id/read',
    requireAuth,
    requireRole('committee_member', 'treasurer', 'admin'),
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        if (!(await checkDistributedRateLimit(`notif-read:${auth.userAccountId}`, 60, 5 * 60_000))) {
          return res.status(429).json({ error: 'Too many notification updates. Please wait and retry.' });
        }
        const notificationId = String(req.params.id || '').trim();
        if (!isValidUuid(notificationId)) {
          return res.status(400).json({ error: 'Invalid notification ID.' });
        }
        const [updated] = await db
          .update(notifications)
          .set({ isRead: true, readAt: new Date() })
          .where(
            and(
              eq(notifications.id, notificationId),
              eq(notifications.recipientUserId, auth.userAccountId)
            )
          )
          .returning({ id: notifications.id });

        if (!updated) {
          return res.status(404).json({ error: 'Notification not found.' });
        }
        return res.json({ ok: true });
      } catch (error) {
        console.error('Mark notification read error:', error);
        return res.status(500).json({ error: 'Failed to mark notification as read.' });
      }
    }
  );

  router.get(
    '/push/vapid-public-key',
    requireAuth,
    requireRole('committee_member', 'treasurer', 'admin'),
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        if (!(await checkDistributedRateLimit(`push-vapid:${auth.userAccountId}`, 60, 5 * 60_000))) {
          return res.status(429).json({ error: 'Too many push key requests. Please wait and retry.' });
        }
        const [publicKey, existingSubs] = await Promise.all([
          getPublicVapidKey(),
          db
            .select({ id: pushSubscriptions.id })
            .from(pushSubscriptions)
            .where(eq(pushSubscriptions.userId, auth.userAccountId))
            .limit(1),
        ]);
        return res.json({
          publicKey,
          hasSubscription: existingSubs.length > 0,
        });
      } catch (error) {
        console.error('Load VAPID public key error:', error);
        return res.status(500).json({ error: 'Failed to load push notification key.' });
      }
    }
  );

  router.post(
    '/push/subscribe',
    requireAuth,
    requireRole('committee_member', 'treasurer', 'admin'),
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        if (!(await checkDistributedRateLimit(`push-sub:${auth.userAccountId}`, 20, 15 * 60_000))) {
          return res.status(429).json({ error: 'Too many push subscription updates. Please wait and retry.' });
        }
        const validated = validatePushSubscriptionPayload(req.body?.subscription || req.body);
        if (!validated) {
          return res.status(400).json({ error: 'Invalid Web Push subscription payload.' });
        }
        const userAgent = String(req.headers['user-agent'] || '').slice(0, 300) || null;
        await db
          .insert(pushSubscriptions)
          .values({
            userId: auth.userAccountId,
            endpoint: validated.endpoint,
            p256dh: validated.p256dh,
            auth: validated.auth,
            userAgent,
          })
          .onConflictDoUpdate({
            target: pushSubscriptions.endpoint,
            set: {
              userId: auth.userAccountId,
              p256dh: validated.p256dh,
              auth: validated.auth,
              userAgent,
              updatedAt: new Date(),
            },
          });

        return res.json({ ok: true });
      } catch (error) {
        console.error('Push subscribe error:', error);
        return res.status(500).json({ error: 'Failed to save push notification subscription.' });
      }
    }
  );

  router.post(
    '/push/unsubscribe',
    requireAuth,
    requireRole('committee_member', 'treasurer', 'admin'),
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        if (!(await checkDistributedRateLimit(`push-unsub:${auth.userAccountId}`, 20, 15 * 60_000))) {
          return res.status(429).json({ error: 'Too many push unsubscribe requests. Please wait and retry.' });
        }
        const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
        if (endpoint) {
          await db
            .delete(pushSubscriptions)
            .where(
              and(
                eq(pushSubscriptions.userId, auth.userAccountId),
                eq(pushSubscriptions.endpoint, endpoint)
              )
            );
        } else {
          await db
            .delete(pushSubscriptions)
            .where(eq(pushSubscriptions.userId, auth.userAccountId));
        }
        return res.json({ ok: true });
      } catch (error) {
        console.error('Push unsubscribe error:', error);
        return res.status(500).json({ error: 'Failed to remove push notification subscription.' });
      }
    }
  );

  // ============================================================================
  // 2. PUBLIC SITE CONFIG, ASSISTANCE REQUEST & TRACKER (ZERO DATA LEAK)
  // ============================================================================
  router.get('/public/site-config', async (_req, res) => {
    try {
      await ensureReferenceData();
      const [config] = await db
        .select()
        .from(siteSettings)
        .where(eq(siteSettings.id, 'default'))
        .limit(1);
      return res.json({ config: config || null, googleClientId: GOOGLE_CLIENT_ID });
    } catch (error) {
      console.error('Fetch site config error:', error);
      return res.status(500).json({ error: 'Failed to load site configuration.' });
    }
  });

  router.put(
    '/admin/site-config',
    requireAuth,
    requireRole('admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        await ensureReferenceData();
        const auth = req.auth!;
        const body = req.body || {};

        const appTitleEn = String(body.appTitleEn || '').trim().slice(0, 100);
        const appTitleTa = String(body.appTitleTa || '').trim().slice(0, 120);
        if (!appTitleEn || !appTitleTa) {
          return res.status(400).json({ error: 'Both English and Tamil app titles are required.' });
        }

        const logoDataUrl =
          body.logoDataUrl !== undefined ? validateAvatarDataUrl(body.logoDataUrl) : null;
        const heroBadgeEn = String(body.heroBadgeEn || '').trim().slice(0, 140) || null;
        const heroBadgeTa = String(body.heroBadgeTa || '').trim().slice(0, 160) || null;
        const heroSubtitleEn = String(body.heroSubtitleEn || '').trim().slice(0, 500);
        const heroSubtitleTa = String(body.heroSubtitleTa || '').trim().slice(0, 500);
        if (!heroSubtitleEn || !heroSubtitleTa) {
          return res.status(400).json({ error: 'Both English and Tamil hero subtitles are required.' });
        }

        const rawHighlights = Array.isArray(body.highlights) ? body.highlights.slice(0, 8) : [];
        const highlights = rawHighlights.map((h: any, idx: number) => {
          const titleEn = String(h?.titleEn || '').trim().slice(0, 100);
          const titleTa = String(h?.titleTa || '').trim().slice(0, 120);
          const bodyEn = String(h?.bodyEn || '').trim().slice(0, 280);
          const bodyTa = String(h?.bodyTa || '').trim().slice(0, 320);
          if (!titleEn || !bodyEn) {
            throw new Error(`Content block #${idx + 1} requires an English title and text.`);
          }
          return {
            id: String(h?.id || `h-${idx + 1}`).slice(0, 50),
            titleEn,
            titleTa: titleTa || titleEn,
            bodyEn,
            bodyTa: bodyTa || bodyEn,
          };
        });

        const rawSlides = Array.isArray(body.sliderPhotos) ? body.sliderPhotos.slice(0, 10) : [];
        const sliderPhotos = rawSlides.map((s: any, idx: number) => ({
          id: String(s?.id || `slide-${idx + 1}`).slice(0, 50),
          imageDataUrl: validateSlideImageUrl(s?.imageDataUrl),
          captionEn: String(s?.captionEn || '').trim().slice(0, 180),
          captionTa: String(s?.captionTa || '').trim().slice(0, 220),
        }));

        const rawMaxInr =
          body.maxPublicAssistanceInr === undefined ||
          body.maxPublicAssistanceInr === null ||
          body.maxPublicAssistanceInr === ''
            ? 25000
            : Number(body.maxPublicAssistanceInr);
        if (!Number.isInteger(rawMaxInr) || rawMaxInr < 1 || rawMaxInr > 10000000) {
          return res.status(400).json({
            error:
              'Maximum public assistance limit must be a whole number between 1 and 10,000,000 INR.',
          });
        }
        const maxPublicAssistanceInr = rawMaxInr;
        const publicAssistanceEnabled =
          body.publicAssistanceEnabled === undefined ? true : Boolean(body.publicAssistanceEnabled);

        const updated = await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(siteSettings)
            .values({
              id: 'default',
              appTitleEn,
              appTitleTa,
              logoDataUrl,
              heroBadgeEn,
              heroBadgeTa,
              heroSubtitleEn,
              heroSubtitleTa,
              maxPublicAssistanceInr,
              publicAssistanceEnabled,
              highlights,
              sliderPhotos,
              updatedAt: new Date(),
              updatedBy: auth.userAccountId,
            })
            .onConflictDoUpdate({
              target: siteSettings.id,
              set: {
                appTitleEn,
                appTitleTa,
                logoDataUrl,
                heroBadgeEn,
                heroBadgeTa,
                heroSubtitleEn,
                heroSubtitleTa,
                maxPublicAssistanceInr,
                publicAssistanceEnabled,
                highlights,
                sliderPhotos,
                updatedAt: new Date(),
                updatedBy: auth.userAccountId,
              },
            })
            .returning();

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'site_settings',
            entityId: auth.userAccountId,
            action: 'landing_config_updated',
            newValues: {
              appTitleEn,
              appTitleTa,
              hasLogo: Boolean(logoDataUrl),
              maxPublicAssistanceInr,
              publicAssistanceEnabled,
              slidesCount: sliderPhotos.length,
              highlightsCount: highlights.length,
            },
          });

          return row;
        });

        return res.json({ config: updated });
      } catch (error: any) {
        console.error('Update site config error:', error);
        return res.status(400).json({ error: error.message || 'Failed to update landing page settings.' });
      }
    }
  );

  router.patch(
    '/admin/site-config/public-assistance',
    requireAuth,
    requireRole('admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        await ensureReferenceData();
        const auth = req.auth!;
        if (typeof req.body?.enabled !== 'boolean') {
          return res.status(400).json({ error: 'enabled must be a boolean.' });
        }
        const enabled = req.body.enabled;

        const updated = await db.transaction(async (tx) => {
          const [existing] = await tx
            .select({ publicAssistanceEnabled: siteSettings.publicAssistanceEnabled })
            .from(siteSettings)
            .where(eq(siteSettings.id, 'default'))
            .limit(1);

          const [row] = await tx
            .update(siteSettings)
            .set({
              publicAssistanceEnabled: enabled,
              updatedAt: new Date(),
              updatedBy: auth.userAccountId,
            })
            .where(eq(siteSettings.id, 'default'))
            .returning();

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'site_settings',
            entityId: auth.userAccountId,
            action: 'public_assistance_toggled',
            oldValues: { publicAssistanceEnabled: existing?.publicAssistanceEnabled ?? true },
            newValues: { publicAssistanceEnabled: enabled },
          });

          return row;
        });

        return res.json({ config: updated });
      } catch (error: any) {
        console.error('Toggle public assistance error:', error);
        return res.status(500).json({ error: error.message || 'Failed to update public assistance setting.' });
      }
    }
  );

  router.get('/public/assistance-reasons', async (_req, res) => {
    try {
      await ensureReferenceData();
      const rows = await db
        .select({
          id: assistanceReasons.id,
          nameEn: assistanceReasons.nameEn,
          nameTa: assistanceReasons.nameTa,
          status: assistanceReasons.status,
        })
        .from(assistanceReasons)
        .where(eq(assistanceReasons.status, 'active'))
        .orderBy(asc(assistanceReasons.nameEn));
      return res.json({ reasons: rows });
    } catch (error) {
      console.error('Fetch public assistance reasons error:', error);
      return res.status(500).json({ error: 'Failed to load assistance reasons.' });
    }
  });

  router.get('/public/streets', async (req, res) => {
    try {
      const ip = getClientIp(req);
      if (!(await checkDistributedRateLimit(`public-streets:${ip}`, 60, 60_000))) {
        return res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
      }
      const rows = await db
        .select({
          id: streets.id,
          nameEn: streets.nameEn,
          nameTa: streets.nameTa,
        })
        .from(streets)
        .where(eq(streets.status, 'active'))
        .orderBy(asc(streets.nameEn));
      return res.json({ streets: rows });
    } catch (error) {
      console.error('Fetch public streets error:', error);
      return res.status(500).json({ error: 'Failed to load streets.' });
    }
  });

  router.post('/public/assistance', async (req, res) => {
    try {
      const ip = getClientIp(req);
      if (!(await checkDistributedRateLimit(`public-asst:${ip}`, 5, 15 * 60_000))) {
        return res.status(429).json({ error: 'Rate limit exceeded. Please try again later.' });
      }
      await ensureReferenceData();

      const body = req.body || {};
      const publicRequesterName = String(body.publicRequesterName || '').trim();
      const publicRequesterPhone = String(body.publicRequesterPhone || '').trim();
      const beneficiaryNameEn = String(body.beneficiaryName ?? body.beneficiaryNameEn ?? '').trim();
      const beneficiaryNameTa: string | null = null;
      const familyNameEn = String(body.familyNameEn || '').trim() || null;
      const familyNameTa = String(body.familyNameTa || '').trim() || null;
      const streetEn = String(body.streetEn || '').trim() || null;
      const streetTa = String(body.streetTa || '').trim() || null;
      const rawReasonId = typeof body.reasonId === 'string' ? body.reasonId.trim() : '';
      const rawReasonText = String(body.reason || '').trim();
      const requestType = 'normal' as const;
      if (
        body.currencyCode !== undefined &&
        String(body.currencyCode).trim().toUpperCase() !== 'INR'
      ) {
        return res.status(400).json({
          error: 'Public assistance requests are accepted in INR only.',
        });
      }
      const currencyCode = 'INR';
      const amountNum = Number(body.requestedAmount);

      const [siteRow] = await db
        .select({
          maxPublicAssistanceInr: siteSettings.maxPublicAssistanceInr,
          publicAssistanceEnabled: siteSettings.publicAssistanceEnabled,
        })
        .from(siteSettings)
        .where(eq(siteSettings.id, 'default'))
        .limit(1);
      if (siteRow && siteRow.publicAssistanceEnabled === false) {
        return res.status(403).json({
          error: 'Public assistance requests are currently disabled by an administrator.',
          code: 'PUBLIC_ASSISTANCE_DISABLED',
        });
      }
      const maxPublicAssistanceInr =
        siteRow?.maxPublicAssistanceInr && siteRow.maxPublicAssistanceInr > 0
          ? siteRow.maxPublicAssistanceInr
          : 25000;

      let resolvedReasonId: string | null = null;
      let resolvedReasonText = rawReasonText;
      if (rawReasonId) {
        if (!isValidUuid(rawReasonId)) {
          return res.status(400).json({ error: 'Selected reason is invalid.' });
        }
        const [reasonRow] = await db
          .select()
          .from(assistanceReasons)
          .where(and(eq(assistanceReasons.id, rawReasonId), eq(assistanceReasons.status, 'active')))
          .limit(1);
        if (!reasonRow) {
          return res.status(400).json({ error: 'Selected assistance reason is inactive or not found.' });
        }
        resolvedReasonId = reasonRow.id;
        resolvedReasonText = rawReasonText
          ? `${reasonRow.nameEn} — ${rawReasonText}`
          : reasonRow.nameEn;
      }

      if (!publicRequesterName || !beneficiaryNameEn || !resolvedReasonText || !Number.isFinite(amountNum) || amountNum <= 0) {
        return res.status(400).json({
          error: 'Requester name, beneficiary name, positive amount, and reason are required.',
        });
      }
      if (amountNum > maxPublicAssistanceInr) {
        return res.status(400).json({
          error: `Requested amount must be less than or equal to ${maxPublicAssistanceInr.toLocaleString('en-IN')} INR.`,
        });
      }

      let attachmentData: ReturnType<typeof validateAttachmentPayload> = null;
      if (body.attachment) {
        attachmentData = validateAttachmentPayload(body.attachment);
      }

      const result = await db.transaction(async (tx) => {
        const requestNumber = await generateNextAssistanceRequestNumber(tx);
        // Find active committee members to freeze eligible voter set
        const committeeRole = await tx
          .select()
          .from(roles)
          .where(eq(roles.code, 'committee_member'))
          .limit(1);

        const eligibleRows = committeeRole.length
          ? await tx
              .select({ memberId: memberRoles.memberId })
              .from(memberRoles)
              .innerJoin(members, eq(memberRoles.memberId, members.id))
              .where(and(eq(memberRoles.roleId, committeeRole[0].id), eq(members.status, 'active')))
          : [];

        const initialStatus = eligibleRows.length > 0 ? 'pending_approval' : 'submitted';

        const [created] = await tx
          .insert(assistanceRequests)
          .values({
            requestNumber,
            publicRequesterName,
            publicRequesterPhone: publicRequesterPhone || null,
            beneficiaryNameEn,
            beneficiaryNameTa,
            familyNameEn,
            familyNameTa,
            streetEn,
            streetTa,
            requestedAmount: amountNum.toFixed(2),
            currencyCode,
            reasonId: resolvedReasonId,
            reason: resolvedReasonText,
            requestType,
            status: initialStatus,
            publicTrackingTokenHash: null,
          })
          .returning();

        if (eligibleRows.length > 0) {
          const requiredApprovals = Math.ceil(eligibleRows.length * 0.5);
          const [round] = await tx
            .insert(approvalRounds)
            .values({
              assistanceRequestId: created.id,
              eligibleCommitteeCount: eligibleRows.length,
              requiredApprovals,
              approvalType: requestType,
            })
            .returning();

          for (const row of eligibleRows) {
            await tx.insert(approvalEligibleMembers).values({
              approvalRoundId: round.id,
              committeeMemberId: row.memberId,
            });
          }
        }

        if (attachmentData) {
          await insertAttachmentRecord(tx, {
            entityType: 'assistance_request',
            entityId: created.id,
            ...attachmentData,
          });
        }

        const notifDispatch = await notifyCommitteeMembers(tx, {
          type: 'assistance_triggered',
          assistanceRequestId: created.id,
          requestNumber,
          beneficiaryNameEn,
          requestedAmount: amountNum.toFixed(2),
          currencyCode,
          requestType,
        });

        await recordAudit(tx, {
          actorRoleCodes: ['public'],
          entityType: 'assistance_request',
          entityId: created.id,
          action: 'public_assistance_submitted',
          newValues: {
            requestNumber,
            requestType,
            currencyCode,
            requestedAmount: amountNum.toFixed(2),
            status: initialStatus,
          },
        });

        return { created, notifDispatch };
      });

      void sendWebPushToUsers(result.notifDispatch.recipientUserIds, {
        title: result.notifDispatch.titleEn,
        body: result.notifDispatch.messageEn,
        url: '/',
        tag: `assistance-${result.created.id}`,
        entityType: 'assistance_request',
        entityId: result.created.id,
      });

      return res.status(201).json({
        requestNumber: result.created.requestNumber,
        status: result.created.status,
      });
    } catch (error: any) {
      console.error('Public assistance submission error:', error);
      return res.status(400).json({ error: error.message || 'Failed to submit assistance request.' });
    }
  });

  router.post('/public/assistance/track', async (req, res) => {
    try {
      const ip = getClientIp(req);
      if (!(await checkDistributedRateLimit(`public-track:${ip}`, 20, 15 * 60_000))) {
        return res.status(429).json({ error: 'Rate limit exceeded. Try again later.' });
      }
      const rawRequestDate =
        typeof req.body?.requestDate === 'string' ? req.body.requestDate.trim() : '';
      const rawSequenceNumber =
        req.body?.sequenceNumber !== undefined ? String(req.body.sequenceNumber).trim() : '';
      const rawRequestNumber = String(req.body?.requestNumber || '').trim().toUpperCase();

      let requestNumber = '';
      if (rawRequestDate || rawSequenceNumber) {
        const built = buildRequestNumberFromDateAndSequence(rawRequestDate, rawSequenceNumber);
        if (!built) {
          return res.status(400).json({
            error: 'Please select a valid request date and 6-digit sequence number.',
          });
        }
        requestNumber = built;
      } else if (/^\d{14}$/.test(rawRequestNumber) || /^REQ-[A-Z0-9-]{4,30}$/.test(rawRequestNumber)) {
        requestNumber = rawRequestNumber;
      } else {
        return res.status(400).json({
          error: 'Please select a valid request date and 6-digit sequence number.',
        });
      }

      const [found] = await db
        .select({
          requestNumber: assistanceRequests.requestNumber,
          status: assistanceRequests.status,
          requestType: assistanceRequests.requestType,
          currencyCode: assistanceRequests.currencyCode,
          requestedAmount: assistanceRequests.requestedAmount,
          createdAt: assistanceRequests.createdAt,
          paidAt: assistanceRequests.paidAt,
        })
        .from(assistanceRequests)
        .where(eq(assistanceRequests.requestNumber, requestNumber))
        .limit(1);

      if (!found) {
        return res.status(404).json({ error: 'No matching assistance request found.' });
      }

      return res.json({
        requestNumber: found.requestNumber,
        status: found.status,
        requestType: found.requestType,
        currencyCode: found.currencyCode,
        requestedAmount: found.requestedAmount,
        createdAt: found.createdAt,
        paidAt: found.paidAt,
      });
    } catch (error) {
      console.error('Public tracking error:', error);
      return res.status(500).json({ error: 'Failed to retrieve status.' });
    }
  });

  // ============================================================================
  // 3. ROLE-SCOPED DASHBOARD
  // ============================================================================
  router.get('/dashboard', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const auth = req.auth!;
      const nowIso = new Date().toISOString();
      const rawPeriod = String(req.query.period || 'all_time');
      const period: 'all_time' | 'yearly' | 'monthly' =
        rawPeriod === 'yearly' || rawPeriod === 'monthly' ? rawPeriod : 'all_time';

      const rawYear = String(req.query.year || '');
      const year = /^\d{4}$/.test(rawYear) ? rawYear : nowIso.slice(0, 4);

      const rawMonth = String(req.query.month || '');
      const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(rawMonth) ? rawMonth : nowIso.slice(0, 7);

      let periodRange: { startDate: string; endDate: string } | undefined;
      let trendMonths: string[] = [];

      if (period === 'yearly') {
        periodRange = {
          startDate: `${year}-01-01`,
          endDate: `${year}-12-31`,
        };
        for (let m = 1; m <= 12; m++) {
          trendMonths.push(`${year}-${String(m).padStart(2, '0')}`);
        }
      } else if (period === 'monthly') {
        const [yearStr, monthStr] = month.split('-');
        const baseYear = Number(yearStr);
        const baseMonthIdx = Number(monthStr) - 1;
        const selectedMonthLastDay = new Date(Date.UTC(baseYear, baseMonthIdx + 1, 0)).getUTCDate();
        periodRange = {
          startDate: `${month}-01`,
          endDate: `${month}-${String(selectedMonthLastDay).padStart(2, '0')}`,
        };
        for (let i = 5; i >= 0; i--) {
          const d = new Date(Date.UTC(baseYear, baseMonthIdx - i, 1));
          trendMonths.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
        }
      } else {
        // all_time: cumulative balances & collections, plus trailing 6-month trend ending at current month
        const currentYear = Number(nowIso.slice(0, 4));
        const currentMonthIdx = Number(nowIso.slice(5, 7)) - 1;
        for (let i = 5; i >= 0; i--) {
          const d = new Date(Date.UTC(currentYear, currentMonthIdx - i, 1));
          trendMonths.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
        }
      }

      const trendStart = `${trendMonths[0]}-01`;
      const lastTrendParts = trendMonths[trendMonths.length - 1].split('-').map(Number);
      const trendEndLastDay = new Date(
        Date.UTC(lastTrendParts[0], lastTrendParts[1], 0)
      ).getUTCDate();
      const trendEnd = `${trendMonths[trendMonths.length - 1]}-${String(trendEndLastDay).padStart(2, '0')}`;

      const accountBalances = await getAccountBalances(db, periodRange);
      const currentAccountBalances = periodRange ? await getAccountBalances(db) : accountBalances;

      const findBal = (rows: typeof accountBalances, code: string) =>
        rows.find((a) => a.accountCode === code)?.balance ?? '0.00';

      const inrAssetAccounts = accountBalances.filter(
        (a) => a.accountType === 'asset' && a.currencyCode === 'INR'
      );
      const aedAssetAccounts = accountBalances.filter(
        (a) => a.accountType === 'asset' && a.currencyCode === 'AED'
      );

      const totalInrMinor = inrAssetAccounts.reduce((acc, a) => acc + toMinorUnits(a.balance), 0);
      const totalAedMinor = aedAssetAccounts.reduce((acc, a) => acc + toMinorUnits(a.balance), 0);

      const currentInrMinor = currentAccountBalances
        .filter((a) => a.accountType === 'asset' && a.currencyCode === 'INR')
        .reduce((acc, a) => acc + toMinorUnits(a.balance), 0);
      const currentAedMinor = currentAccountBalances
        .filter((a) => a.accountType === 'asset' && a.currencyCode === 'AED')
        .reduce((acc, a) => acc + toMinorUnits(a.balance), 0);

      const [memberCountsRow] = await db
        .select({
          totalMembers: sql<number>`COUNT(*)::int`,
          activeMembers: sql<number>`COUNT(*) FILTER (WHERE ${members.status} = 'active')::int`,
          inactiveMembers: sql<number>`COUNT(*) FILTER (WHERE ${members.status} != 'active')::int`,
        })
        .from(members);

      const [pendingPaymentsCountRow] = await db
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(paymentSubmissions)
        .where(eq(paymentSubmissions.status, 'pending'));

      const [pendingAssistanceCountRow] = await db
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(assistanceRequests)
        .where(inArray(assistanceRequests.status, ['submitted', 'pending_approval']));

      const [approvedUnpaidAssistanceRow] = await db
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(assistanceRequests)
        .where(inArray(assistanceRequests.status, ['approved', 'ready_for_payout']));

      const periodStartTs = periodRange ? new Date(`${periodRange.startDate}T00:00:00.000Z`) : null;
      const periodEndTs = periodRange ? new Date(`${periodRange.endDate}T23:59:59.999Z`) : null;

      const [supportStatsRow] = await db
        .select({
          received: sql<number>`COUNT(*) FILTER (WHERE ${assistanceRequests.status} != 'cancelled')::int`,
          pending: sql<number>`COUNT(*) FILTER (WHERE ${assistanceRequests.status} IN ('submitted', 'pending_approval'))::int`,
          approved: sql<number>`COUNT(*) FILTER (WHERE ${assistanceRequests.status} IN ('approved', 'ready_for_payout', 'paid'))::int`,
          awaitingPayout: sql<number>`COUNT(*) FILTER (WHERE ${assistanceRequests.status} IN ('approved', 'ready_for_payout'))::int`,
          paid: sql<number>`COUNT(*) FILTER (WHERE ${assistanceRequests.status} = 'paid')::int`,
          rejected: sql<number>`COUNT(*) FILTER (WHERE ${assistanceRequests.status} = 'rejected')::int`,
          cancelled: sql<number>`COUNT(*) FILTER (WHERE ${assistanceRequests.status} = 'cancelled')::int`,
          emergency: sql<number>`COUNT(*) FILTER (WHERE ${assistanceRequests.status} != 'cancelled' AND ${assistanceRequests.requestType} = 'emergency')::int`,
          normal: sql<number>`COUNT(*) FILTER (WHERE ${assistanceRequests.status} != 'cancelled' AND ${assistanceRequests.requestType} = 'normal')::int`,
        })
        .from(assistanceRequests)
        .where(
          periodStartTs && periodEndTs
            ? and(
                gte(assistanceRequests.createdAt, periodStartTs),
                lte(assistanceRequests.createdAt, periodEndTs)
              )
            : undefined
        );

      const [paidInPeriodRow] = await db
        .select({
          count: sql<number>`COUNT(*)::int`,
        })
        .from(assistanceRequests)
        .where(
          periodStartTs && periodEndTs
            ? and(
                eq(assistanceRequests.status, 'paid'),
                gte(assistanceRequests.paidAt, periodStartTs),
                lte(assistanceRequests.paidAt, periodEndTs)
              )
            : eq(assistanceRequests.status, 'paid')
        );

      const openDuesRows = await db
        .select({
          currencyCode: contributionDues.currencyCode,
          count: sql<number>`COUNT(*)::int`,
          total: sql<string>`COALESCE(SUM(${contributionDues.dueAmount}), 0)`,
        })
        .from(contributionDues)
        .innerJoin(members, eq(contributionDues.memberId, members.id))
        .where(
          and(
            inArray(contributionDues.status, ['unpaid', 'partially_paid']),
            ne(members.contributionFrequency, 'non_contributor'),
            sql`EXISTS (
              SELECT 1 FROM member_roles mr
              INNER JOIN roles r ON r.id = mr.role_id
              WHERE mr.member_id = ${contributionDues.memberId} AND r.code = 'member'
            )`,
            ...(periodRange
              ? [
                  gte(contributionDues.periodStart, periodRange.startDate),
                  lte(contributionDues.periodStart, periodRange.endDate),
                ]
              : [])
          )
        )
        .groupBy(contributionDues.currencyCode);

      const openDuesInrRow = openDuesRows.find((r) => r.currencyCode === 'INR');
      const openDuesAedRow = openDuesRows.find((r) => r.currencyCode === 'AED');
      const openDuesCount = openDuesRows.reduce((acc, r) => acc + r.count, 0);

      const [uaeSettlementAgg] = await db
        .select({
          count: sql<number>`COUNT(*)::int`,
          totalAed: sql<string>`COALESCE(SUM(${monthlyUaeSettlements.totalAedCollected}), 0)`,
          totalNetInr: sql<string>`COALESCE(SUM(${monthlyUaeSettlements.netInrAmount}), 0)`,
        })
        .from(monthlyUaeSettlements)
        .where(
          periodRange
            ? and(
                eq(monthlyUaeSettlements.status, 'confirmed'),
                gte(monthlyUaeSettlements.settlementMonth, periodRange.startDate),
                lte(monthlyUaeSettlements.settlementMonth, periodRange.endDate)
              )
            : eq(monthlyUaeSettlements.status, 'confirmed')
        );

      const [latestSettlement] = await db
        .select({
          settlementMonth: monthlyUaeSettlements.settlementMonth,
          totalAedCollected: monthlyUaeSettlements.totalAedCollected,
          netInrAmount: monthlyUaeSettlements.netInrAmount,
          exchangeRateInrPerAed: monthlyUaeSettlements.exchangeRateInrPerAed,
        })
        .from(monthlyUaeSettlements)
        .where(eq(monthlyUaeSettlements.status, 'confirmed'))
        .orderBy(desc(monthlyUaeSettlements.settlementMonth))
        .limit(1);

      // Own confirmed contributions (filtered by selected period when yearly/monthly)
      const ownLatestFive = auth.memberId
        ? await db
            .select({
              id: paymentSubmissions.id,
              paymentDate: paymentSubmissions.paymentDate,
              amount: paymentSubmissions.amount,
              currencyCode: paymentSubmissions.currencyCode,
              paymentMethod: paymentSubmissions.paymentMethod,
              transactionReference: paymentSubmissions.transactionReference,
              approvedAt: paymentSubmissions.approvedAt,
              fundTransactionId: paymentSubmissions.fundTransactionId,
            })
            .from(paymentSubmissions)
            .where(
              periodRange
                ? and(
                    eq(paymentSubmissions.memberId, auth.memberId),
                    eq(paymentSubmissions.status, 'approved'),
                    gte(paymentSubmissions.paymentDate, periodRange.startDate),
                    lte(paymentSubmissions.paymentDate, periodRange.endDate)
                  )
                : and(
                    eq(paymentSubmissions.memberId, auth.memberId),
                    eq(paymentSubmissions.status, 'approved')
                  )
            )
            .orderBy(desc(paymentSubmissions.paymentDate), desc(paymentSubmissions.approvedAt))
            .limit(period === 'all_time' ? 5 : 12)
        : [];

      const [ownMember] = auth.memberId
        ? await db.select().from(members).where(eq(members.id, auth.memberId)).limit(1)
        : [];

      const isOwnNonContributor = ownMember?.contributionFrequency === 'non_contributor';
      const hasMemberRole = auth.roles.includes('member') && !isOwnNonContributor;
      const ownDues =
        auth.memberId && hasMemberRole
          ? await db
              .select()
              .from(contributionDues)
              .where(
                periodRange
                  ? and(
                      eq(contributionDues.memberId, auth.memberId),
                      gte(contributionDues.periodStart, periodRange.startDate),
                      lte(contributionDues.periodStart, periodRange.endDate)
                    )
                  : eq(contributionDues.memberId, auth.memberId)
              )
              .orderBy(desc(contributionDues.periodStart))
              .limit(period === 'all_time' ? 6 : 12)
          : [];

      // Verified collections summary in selected period (all_time, yearly, or monthly)
      const periodCollections = await db
        .select({
          currencyCode: paymentSubmissions.currencyCode,
          total: sql<string>`COALESCE(SUM(${paymentSubmissions.amount}), 0)`,
          count: sql<number>`COUNT(*)::int`,
        })
        .from(paymentSubmissions)
        .where(
          periodRange
            ? and(
                eq(paymentSubmissions.status, 'approved'),
                gte(paymentSubmissions.paymentDate, periodRange.startDate),
                lte(paymentSubmissions.paymentDate, periodRange.endDate)
              )
            : eq(paymentSubmissions.status, 'approved')
        )
        .groupBy(paymentSubmissions.currencyCode);

      // Monthly verified contribution trends for chart (INR & AED separated)
      const trendRows = await db
        .select({
          monthKey: sql<string>`SUBSTR(${paymentSubmissions.paymentDate}, 1, 7)`,
          currencyCode: paymentSubmissions.currencyCode,
          total: sql<string>`COALESCE(SUM(${paymentSubmissions.amount}), 0)`,
          count: sql<number>`COUNT(*)::int`,
        })
        .from(paymentSubmissions)
        .where(
          and(
            eq(paymentSubmissions.status, 'approved'),
            gte(paymentSubmissions.paymentDate, trendStart),
            lte(paymentSubmissions.paymentDate, trendEnd)
          )
        )
        .groupBy(sql`SUBSTR(${paymentSubmissions.paymentDate}, 1, 7)`, paymentSubmissions.currencyCode);

      const monthlyTrends = trendMonths.map((m) => {
        const inrRow = trendRows.find((r) => r.monthKey === m && r.currencyCode === 'INR');
        const aedRow = trendRows.find((r) => r.monthKey === m && r.currencyCode === 'AED');
        return {
          month: m,
          inrTotal: Number(Number(inrRow?.total ?? 0).toFixed(2)),
          aedTotal: Number(Number(aedRow?.total ?? 0).toFixed(2)),
          inrCount: inrRow?.count ?? 0,
          aedCount: aedRow?.count ?? 0,
        };
      });

      const isStaff = auth.roles.some((r) =>
        ['super_admin', 'admin', 'committee_member', 'treasurer', 'auditor'].includes(r)
      );
      const canViewTreasury = auth.roles.some((r) =>
        ['super_admin', 'admin', 'treasurer', 'auditor'].includes(r)
      );

      // Running Amount in Hand time series (INR & AED aggregate asset balances only; no account breakdown)
      const assetDailyRows = await db
        .select({
          txnDate: fundTransactions.transactionDate,
          currencyCode: fundAccounts.currencyCode,
          netDelta: sql<string>`COALESCE(SUM(CASE WHEN ${ledgerEntries.side} = 'debit' THEN ${ledgerEntries.transactionAmount} ELSE -${ledgerEntries.transactionAmount} END), 0)`,
        })
        .from(ledgerEntries)
        .innerJoin(fundTransactions, eq(ledgerEntries.fundTransactionId, fundTransactions.id))
        .innerJoin(fundAccounts, eq(ledgerEntries.fundAccountId, fundAccounts.id))
        .where(eq(fundAccounts.accountType, 'asset'))
        .groupBy(fundTransactions.transactionDate, fundAccounts.currencyCode)
        .orderBy(asc(fundTransactions.transactionDate));

      const dailyDeltas: Array<{ date: string; inrMinor: number; aedMinor: number }> = [];
      const dailyDeltaMap = new Map<string, { inrMinor: number; aedMinor: number }>();
      for (const row of assetDailyRows) {
        const dStr = String(row.txnDate).slice(0, 10);
        const cur = dailyDeltaMap.get(dStr) || { inrMinor: 0, aedMinor: 0 };
        const minor = Math.round(Number(row.netDelta || 0) * 100);
        if (row.currencyCode === 'INR') cur.inrMinor += minor;
        if (row.currencyCode === 'AED') cur.aedMinor += minor;
        dailyDeltaMap.set(dStr, cur);
      }
      for (const [date, val] of Array.from(dailyDeltaMap.entries()).sort((a, b) =>
        a[0].localeCompare(b[0])
      )) {
        dailyDeltas.push({ date, inrMinor: val.inrMinor, aedMinor: val.aedMinor });
      }

      const monthNamesShort = [
        'Jan',
        'Feb',
        'Mar',
        'Apr',
        'May',
        'Jun',
        'Jul',
        'Aug',
        'Sep',
        'Oct',
        'Nov',
        'Dec',
      ];
      const amountInHandSeries: Array<{
        periodKey: string;
        label: string;
        inrAmountInHand: number;
        aedAmountInHand: number;
      }> = [];

      if (period === 'monthly') {
        const [yNum, mNum] = month.split('-').map(Number);
        const lastDay = new Date(Date.UTC(yNum, mNum, 0)).getUTCDate();
        const startDateStr = `${month}-01`;
        let runningInr = 0;
        let runningAed = 0;
        for (const d of dailyDeltas) {
          if (d.date < startDateStr) {
            runningInr += d.inrMinor;
            runningAed += d.aedMinor;
          }
        }
        for (let day = 1; day <= lastDay; day++) {
          const dKey = `${month}-${String(day).padStart(2, '0')}`;
          const delta = dailyDeltaMap.get(dKey);
          if (delta) {
            runningInr += delta.inrMinor;
            runningAed += delta.aedMinor;
          }
          amountInHandSeries.push({
            periodKey: dKey,
            label: String(day).padStart(2, '0'),
            inrAmountInHand: Number((runningInr / 100).toFixed(2)),
            aedAmountInHand: Number((runningAed / 100).toFixed(2)),
          });
        }
      } else if (period === 'yearly') {
        const startDateStr = `${year}-01-01`;
        let runningInr = 0;
        let runningAed = 0;
        for (const d of dailyDeltas) {
          if (d.date < startDateStr) {
            runningInr += d.inrMinor;
            runningAed += d.aedMinor;
          }
        }
        for (let m = 1; m <= 12; m++) {
          const mKey = `${year}-${String(m).padStart(2, '0')}`;
          for (const d of dailyDeltas) {
            if (d.date.startsWith(mKey)) {
              runningInr += d.inrMinor;
              runningAed += d.aedMinor;
            }
          }
          amountInHandSeries.push({
            periodKey: mKey,
            label: monthNamesShort[m - 1],
            inrAmountInHand: Number((runningInr / 100).toFixed(2)),
            aedAmountInHand: Number((runningAed / 100).toFixed(2)),
          });
        }
      } else {
        // all_time: group by month (or by year when spanning > 24 months)
        const currentYear = Number(nowIso.slice(0, 4));
        const currentMonthIdx = Number(nowIso.slice(5, 7)) - 1;
        const defaultStartDate = new Date(Date.UTC(currentYear, currentMonthIdx - 5, 1));
        let startYm = `${defaultStartDate.getUTCFullYear()}-${String(defaultStartDate.getUTCMonth() + 1).padStart(2, '0')}`;
        let endYm = nowIso.slice(0, 7);

        if (dailyDeltas.length > 0) {
          const firstTxnYm = dailyDeltas[0].date.slice(0, 7);
          const lastTxnYm = dailyDeltas[dailyDeltas.length - 1].date.slice(0, 7);
          if (firstTxnYm < startYm) startYm = firstTxnYm;
          if (lastTxnYm > endYm) endYm = lastTxnYm;
        }

        const [sy, sm] = startYm.split('-').map(Number);
        const [ey, em] = endYm.split('-').map(Number);
        const totalMonths = (ey - sy) * 12 + (em - sm) + 1;

        if (totalMonths > 24) {
          let runningInr = 0;
          let runningAed = 0;
          for (let y = sy; y <= ey; y++) {
            const yStr = String(y);
            for (const d of dailyDeltas) {
              if (d.date.startsWith(`${yStr}-`)) {
                runningInr += d.inrMinor;
                runningAed += d.aedMinor;
              }
            }
            amountInHandSeries.push({
              periodKey: yStr,
              label: yStr,
              inrAmountInHand: Number((runningInr / 100).toFixed(2)),
              aedAmountInHand: Number((runningAed / 100).toFixed(2)),
            });
          }
        } else {
          let runningInr = 0;
          let runningAed = 0;
          let cursorY = sy;
          let cursorM = sm;
          while (cursorY < ey || (cursorY === ey && cursorM <= em)) {
            const mKey = `${cursorY}-${String(cursorM).padStart(2, '0')}`;
            for (const d of dailyDeltas) {
              if (d.date.startsWith(`${mKey}-`)) {
                runningInr += d.inrMinor;
                runningAed += d.aedMinor;
              }
            }
            amountInHandSeries.push({
              periodKey: mKey,
              label: `${monthNamesShort[cursorM - 1]} '${String(cursorY).slice(2)}`,
              inrAmountInHand: Number((runningInr / 100).toFixed(2)),
              aedAmountInHand: Number((runningAed / 100).toFixed(2)),
            });
            cursorM += 1;
            if (cursorM > 12) {
              cursorM = 1;
              cursorY += 1;
            }
          }
        }
      }

      const operationalExpensesMinor =
        toMinorUnits(findBal(accountBalances, '5030')) +
        toMinorUnits(findBal(accountBalances, '5040'));

      return res.json({
        period,
        year,
        month,
        amountInHandSeries,
        balances: {
          inrTotal: fromMinorUnits(totalInrMinor),
          aedTotal: fromMinorUnits(totalAedMinor),
          accounts: canViewTreasury ? accountBalances : [],
        },
        amountInHand: canViewTreasury
          ? {
              inrTotal: fromMinorUnits(currentInrMinor),
              aedTotal: fromMinorUnits(currentAedMinor),
              indiaBankInr: findBal(currentAccountBalances, '1010'),
              indiaCashInr: findBal(currentAccountBalances, '1020'),
              uaeCollectionAed: findBal(currentAccountBalances, '1030'),
            }
          : {
              inrTotal: fromMinorUnits(currentInrMinor),
              aedTotal: fromMinorUnits(currentAedMinor),
            },
        amountReleased: canViewTreasury
          ? {
              inrTotal: findBal(accountBalances, '5010'),
              aedTotal: findBal(accountBalances, '5020'),
              payoutCount: paidInPeriodRow?.count ?? 0,
              operationalExpensesInr: fromMinorUnits(operationalExpensesMinor),
              otherInflowsInr: findBal(accountBalances, '4030'),
            }
          : {
              inrTotal: findBal(accountBalances, '5010'),
              aedTotal: findBal(accountBalances, '5020'),
              payoutCount: paidInPeriodRow?.count ?? 0,
            },
        supportRequests: {
          received: supportStatsRow?.received ?? 0,
          pending: supportStatsRow?.pending ?? 0,
          approved: supportStatsRow?.approved ?? 0,
          awaitingPayout: supportStatsRow?.awaitingPayout ?? 0,
          paid: supportStatsRow?.paid ?? 0,
          rejected: supportStatsRow?.rejected ?? 0,
          cancelled: supportStatsRow?.cancelled ?? 0,
          emergency: supportStatsRow?.emergency ?? 0,
          normal: supportStatsRow?.normal ?? 0,
        },
        communitySummary: {
          activeMembers: memberCountsRow?.activeMembers ?? 0,
          totalMembers: memberCountsRow?.totalMembers ?? 0,
          inactiveMembers: memberCountsRow?.inactiveMembers ?? 0,
          pendingPayments: isStaff ? (pendingPaymentsCountRow?.count ?? 0) : undefined,
          pendingAssistance: isStaff ? (pendingAssistanceCountRow?.count ?? 0) : undefined,
          approvedAwaitingPayout: canViewTreasury
            ? (approvedUnpaidAssistanceRow?.count ?? 0)
            : undefined,
          openDues: {
            count: openDuesCount,
            inrTotal: Number(openDuesInrRow?.total ?? 0).toFixed(2),
            aedTotal: Number(openDuesAedRow?.total ?? 0).toFixed(2),
          },
          uaeSettlementSummary: canViewTreasury
            ? {
                confirmedCount: uaeSettlementAgg?.count ?? 0,
                totalAedSettled: Number(uaeSettlementAgg?.totalAed ?? 0).toFixed(2),
                totalNetInr: Number(uaeSettlementAgg?.totalNetInr ?? 0).toFixed(2),
                latest: latestSettlement || null,
              }
            : undefined,
          monthlyCollections: periodCollections,
          periodCollections,
          monthlyTrends,
        },
        ownSummary: {
          hasMemberRole,
          isNonContributor: isOwnNonContributor,
          member: ownMember || null,
          latestFiveConfirmed: ownLatestFive,
          recentDues: ownDues,
        },
      });
    } catch (error) {
      console.error('Dashboard fetch failed:', error);
      return res.status(500).json({ error: 'Failed to load dashboard summary.' });
    }
  });

  // ============================================================================
  // 4. MEMBERS & ROLES MANAGEMENT
  // ============================================================================
  router.get(
    '/members',
    requireAuth,
    requireRole('admin', 'committee_member', 'treasurer', 'auditor'),
    async (_req: AuthedRequest, res) => {
      try {
        const allMembers = await db.select().from(members).orderBy(members.memberNumber);
        const allAccounts = await db
          .select({
            id: userAccounts.id,
            memberId: userAccounts.memberId,
            username: userAccounts.username,
            recoveryEmail: userAccounts.recoveryEmail,
            avatarUrl: userAccounts.avatarDataUrl,
            status: userAccounts.status,
            hasPassword: sql<boolean>`${userAccounts.passwordHash} IS NOT NULL`,
            hasGoogleLink: sql<boolean>`${userAccounts.authUserId} IS NOT NULL`,
            lastLoginAt: userAccounts.lastLoginAt,
          })
          .from(userAccounts);

        const allRoleAssignments = await db
          .select({
            memberId: memberRoles.memberId,
            roleCode: roles.code,
          })
          .from(memberRoles)
          .innerJoin(roles, eq(memberRoles.roleId, roles.id));

        const accountByMember = new Map(allAccounts.map((a) => [a.memberId, a]));
        const rolesByMember = new Map<string, string[]>();
        for (const r of allRoleAssignments) {
          const list = rolesByMember.get(r.memberId) || [];
          list.push(r.roleCode);
          rolesByMember.set(r.memberId, list);
        }

        const enriched = allMembers.map((m) => ({
          ...m,
          userAccount: accountByMember.get(m.id) || null,
          roles: rolesByMember.get(m.id) || [],
        }));

        return res.json({ members: enriched });
      } catch (error) {
        console.error('Fetch members failed:', error);
        return res.status(500).json({ error: 'Failed to fetch members.' });
      }
    }
  );

  router.get(
    '/members/:id/details',
    requireAuth,
    requireRole('admin', 'committee_member', 'treasurer', 'auditor'),
    async (req: AuthedRequest, res) => {
      try {
        const memberId = String(req.params.id || '').trim();
        if (!isValidUuid(memberId)) {
          return res.status(400).json({ error: 'Invalid member ID.' });
        }

        const [member] = await db.select().from(members).where(eq(members.id, memberId)).limit(1);
        if (!member) {
          return res.status(404).json({ error: 'Member not found.' });
        }

        const [account] = await db
          .select({
            id: userAccounts.id,
            memberId: userAccounts.memberId,
            username: userAccounts.username,
            recoveryEmail: userAccounts.recoveryEmail,
            avatarUrl: userAccounts.avatarDataUrl,
            status: userAccounts.status,
            preferredLanguage: userAccounts.preferredLanguage,
            hasPassword: sql<boolean>`${userAccounts.passwordHash} IS NOT NULL`,
            hasGoogleLink: sql<boolean>`${userAccounts.authUserId} IS NOT NULL`,
            lastLoginAt: userAccounts.lastLoginAt,
            createdAt: userAccounts.createdAt,
          })
          .from(userAccounts)
          .where(eq(userAccounts.memberId, memberId))
          .limit(1);

        const roleRows = await db
          .select({
            code: roles.code,
            displayNameEn: roles.displayNameEn,
            displayNameTa: roles.displayNameTa,
            assignedAt: memberRoles.assignedAt,
          })
          .from(memberRoles)
          .innerJoin(roles, eq(memberRoles.roleId, roles.id))
          .where(eq(memberRoles.memberId, memberId));

        const roleCodes = roleRows.map((r) => r.code);
        const hasMemberRole = roleCodes.includes('member');
        const isNonContributor = member.contributionFrequency === 'non_contributor';

        let contributionSummary: {
          unpaidCount: number;
          paidCount: number;
          unpaidInrTotal: string;
          unpaidAedTotal: string;
          paidInrTotal: string;
          paidAedTotal: string;
          dues: Array<typeof contributionDues.$inferSelect>;
          recentPayments: Array<{
            id: string;
            paymentDate: string;
            amount: string;
            currencyCode: string;
            paymentMethod: string;
            transactionReference: string;
            status: string;
          }>;
        } | null = null;

        if (hasMemberRole && !isNonContributor) {
          const dues = await db
            .select()
            .from(contributionDues)
            .where(eq(contributionDues.memberId, memberId))
            .orderBy(desc(contributionDues.periodStart))
            .limit(24);

          const unpaidDues = dues.filter((d) =>
            ['unpaid', 'partially_paid'].includes(d.status)
          );
          const paidDues = dues.filter((d) => d.status === 'paid');

          const unpaidInrMinor = unpaidDues
            .filter((d) => d.currencyCode === 'INR')
            .reduce((acc, d) => acc + toMinorUnits(d.dueAmount), 0);
          const unpaidAedMinor = unpaidDues
            .filter((d) => d.currencyCode === 'AED')
            .reduce((acc, d) => acc + toMinorUnits(d.dueAmount), 0);

          const approvedPayments = await db
            .select({
              currencyCode: paymentSubmissions.currencyCode,
              total: sql<string>`COALESCE(SUM(${paymentSubmissions.amount}), 0)`,
            })
            .from(paymentSubmissions)
            .where(
              and(
                eq(paymentSubmissions.memberId, memberId),
                eq(paymentSubmissions.status, 'approved')
              )
            )
            .groupBy(paymentSubmissions.currencyCode);

          const recentPayments = await db
            .select({
              id: paymentSubmissions.id,
              paymentDate: paymentSubmissions.paymentDate,
              amount: paymentSubmissions.amount,
              currencyCode: paymentSubmissions.currencyCode,
              paymentMethod: paymentSubmissions.paymentMethod,
              transactionReference: paymentSubmissions.transactionReference,
              status: paymentSubmissions.status,
            })
            .from(paymentSubmissions)
            .where(eq(paymentSubmissions.memberId, memberId))
            .orderBy(desc(paymentSubmissions.paymentDate), desc(paymentSubmissions.createdAt))
            .limit(10);

          contributionSummary = {
            unpaidCount: unpaidDues.length,
            paidCount: paidDues.length,
            unpaidInrTotal: fromMinorUnits(unpaidInrMinor),
            unpaidAedTotal: fromMinorUnits(unpaidAedMinor),
            paidInrTotal: approvedPayments.find((p) => p.currencyCode === 'INR')?.total ?? '0.00',
            paidAedTotal: approvedPayments.find((p) => p.currencyCode === 'AED')?.total ?? '0.00',
            dues,
            recentPayments,
          };
        }

        return res.json({
          member,
          userAccount: account || null,
          roles: roleCodes,
          roleDetails: roleRows,
          hasMemberRole,
          isNonContributor,
          contributionSummary,
        });
      } catch (error) {
        console.error('Fetch member details failed:', error);
        return res.status(500).json({ error: 'Failed to load member details.' });
      }
    }
  );

  router.post(
    '/members',
    requireAuth,
    requireRole('admin', 'committee_member'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const body = req.body || {};
        const providedMemberNumber = String(body.memberNumber || '').trim().toUpperCase();
        const fullNameEn = String(body.fullNameEn || '').trim();
        const frequency =
          body.contributionFrequency === 'yearly' || body.contributionFrequency === 'non_contributor'
            ? body.contributionFrequency
            : 'monthly';
        const expectedCurrency = isValidCurrency(body.expectedContributionCurrency)
          ? body.expectedContributionCurrency
          : 'INR';
        const defaultExpectedAmt = expectedCurrency === 'AED' ? 25 : 500;
        const expectedAmt =
          frequency === 'non_contributor'
            ? 0
            : body.expectedContributionAmount !== undefined && body.expectedContributionAmount !== ''
              ? Number(body.expectedContributionAmount)
              : defaultExpectedAmt;

        if (!fullNameEn || !Number.isFinite(expectedAmt) || expectedAmt < 0) {
          return res.status(400).json({
            error: 'English full name and non-negative expected contribution are required.',
          });
        }
        const memberEmail = String(body.email || '').trim().toLowerCase() || null;
        if (memberEmail && !isValidEmail(memberEmail)) {
          return res.status(400).json({ error: 'Please provide a valid email address.' });
        }

        const created = await db.transaction(async (tx) => {
          let memberNumber = providedMemberNumber;
          if (!memberNumber) {
            await tx.execute(sql`SELECT pg_advisory_xact_lock(914201)`);
            const existingRows = await tx
              .select({ memberNumber: members.memberNumber })
              .from(members);
            let maxSeq = 0;
            for (const row of existingRows) {
              const match = /^M-(\d+)$/i.exec(row.memberNumber.trim());
              if (match) {
                const seq = Number(match[1]);
                if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
              }
            }
            memberNumber = `M-${String(maxSeq + 1).padStart(4, '0')}`;
          }

          const [member] = await tx
            .insert(members)
            .values({
              memberNumber,
              fullNameEn,
              fullNameTa: String(body.fullNameTa || '').trim() || null,
              phoneNumber: String(body.phoneNumber || '').trim() || null,
              email: memberEmail,
              streetEn: String(body.streetEn || '').trim() || null,
              streetTa: String(body.streetTa || '').trim() || null,
              locationEn: String(body.locationEn || '').trim() || null,
              locationTa: String(body.locationTa || '').trim() || null,
              contributionFrequency: frequency,
              expectedContributionAmount: expectedAmt.toFixed(2),
              expectedContributionCurrency: expectedCurrency,
              status: 'active',
              createdBy: auth.userAccountId,
              updatedBy: auth.userAccountId,
            })
            .returning();

          // Default 'member' role
          const [memberRole] = await tx
            .select()
            .from(roles)
            .where(eq(roles.code, 'member'))
            .limit(1);
          if (memberRole) {
            await tx.insert(memberRoles).values({
              memberId: member.id,
              roleId: memberRole.id,
              assignedBy: auth.userAccountId,
            });
          }

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'member',
            entityId: member.id,
            action: 'member_created',
            newValues: {
              memberNumber: member.memberNumber,
              fullNameEn: member.fullNameEn,
              expectedContributionAmount: member.expectedContributionAmount,
              expectedContributionCurrency: member.expectedContributionCurrency,
            },
          });

          return member;
        });

        return res.status(201).json({ member: created });
      } catch (error: any) {
        if (String(error?.code) === '23505') {
          return res.status(409).json({ error: 'Member number already exists.' });
        }
        console.error('Create member failed:', error);
        return res.status(500).json({ error: 'Failed to create member.' });
      }
    }
  );

  router.patch(
    '/members/:id',
    requireAuth,
    requireRole('admin', 'committee_member'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const memberId = String(req.params.id || '').trim();
        if (!isValidUuid(memberId)) {
          return res.status(400).json({ error: 'Invalid member ID.' });
        }
        const body = req.body || {};

        const [existing] = await db.select().from(members).where(eq(members.id, memberId)).limit(1);
        if (!existing) {
          return res.status(404).json({ error: 'Member not found.' });
        }

        const targetIsSuperAdmin = await memberHasSuperAdminRole(db, memberId);
        const superAdminCheck = validateSuperAdminMutation({
          action: 'member_patch',
          targetIsSuperAdmin,
          targetMemberId: memberId,
          actorMemberId: auth.memberId,
          actorRoles: auth.roles,
          requestedStatus: typeof body.status === 'string' ? body.status : undefined,
        });
        if (!superAdminCheck.allowed) {
          return res.status(superAdminCheck.status).json({ error: superAdminCheck.error });
        }

        const nextFrequency =
          body.contributionFrequency === 'monthly' ||
          body.contributionFrequency === 'yearly' ||
          body.contributionFrequency === 'non_contributor'
            ? body.contributionFrequency
            : existing.contributionFrequency;
        const expectedAmt =
          nextFrequency === 'non_contributor'
            ? 0
            : body.expectedContributionAmount !== undefined && body.expectedContributionAmount !== ''
              ? Number(body.expectedContributionAmount)
              : Number(existing.expectedContributionAmount);
        if (!Number.isFinite(expectedAmt) || expectedAmt < 0) {
          return res.status(400).json({ error: 'Expected contribution cannot be negative.' });
        }
        const nextEmail =
          body.email !== undefined
            ? String(body.email || '').trim().toLowerCase() || null
            : existing.email;
        if (body.email !== undefined && nextEmail && !isValidEmail(nextEmail)) {
          return res.status(400).json({ error: 'Please provide a valid email address.' });
        }

        const updated = await db.transaction(async (tx) => {
          const nextStatus =
            body.status === 'active' || body.status === 'inactive' ? body.status : existing.status;

          const [row] = await tx
            .update(members)
            .set({
              fullNameEn:
                body.fullNameEn !== undefined ? String(body.fullNameEn).trim() : existing.fullNameEn,
              fullNameTa:
                body.fullNameTa !== undefined
                  ? String(body.fullNameTa).trim() || null
                  : existing.fullNameTa,
              phoneNumber:
                body.phoneNumber !== undefined
                  ? String(body.phoneNumber).trim() || null
                  : existing.phoneNumber,
              email: nextEmail,
              streetEn:
                body.streetEn !== undefined
                  ? String(body.streetEn).trim() || null
                  : existing.streetEn,
              streetTa:
                body.streetTa !== undefined
                  ? String(body.streetTa).trim() || null
                  : existing.streetTa,
              locationEn:
                body.locationEn !== undefined
                  ? String(body.locationEn).trim() || null
                  : existing.locationEn,
              locationTa:
                body.locationTa !== undefined
                  ? String(body.locationTa).trim() || null
                  : existing.locationTa,
              contributionFrequency: nextFrequency,
              expectedContributionAmount: expectedAmt.toFixed(2),
              expectedContributionCurrency: isValidCurrency(body.expectedContributionCurrency)
                ? body.expectedContributionCurrency
                : existing.expectedContributionCurrency,
              status: nextStatus,
              updatedAt: new Date(),
              updatedBy: auth.userAccountId,
            })
            .where(eq(members.id, memberId))
            .returning();

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'member',
            entityId: memberId,
            action: nextStatus !== existing.status ? `member_status_${nextStatus}` : 'member_updated',
            oldValues: {
              fullNameEn: existing.fullNameEn,
              expectedContributionAmount: existing.expectedContributionAmount,
              expectedContributionCurrency: existing.expectedContributionCurrency,
              status: existing.status,
            },
            newValues: {
              fullNameEn: row.fullNameEn,
              expectedContributionAmount: row.expectedContributionAmount,
              expectedContributionCurrency: row.expectedContributionCurrency,
              status: row.status,
            },
          });

          return row;
        });

        return res.json({ member: updated });
      } catch (error) {
        console.error('Update member failed:', error);
        return res.status(500).json({ error: 'Failed to update member.' });
      }
    }
  );

  router.post(
    '/members/:id/account',
    requireAuth,
    requireRole('admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const memberId = String(req.params.id || '').trim();
        if (!isValidUuid(memberId)) {
          return res.status(400).json({ error: 'Invalid member ID.' });
        }
        const username = String(req.body?.username || '').trim().toLowerCase();
        const recoveryEmail = String(req.body?.recoveryEmail || '').trim().toLowerCase() || null;
        const password = String(req.body?.password || '');
        const status = req.body?.status === 'disabled' ? 'disabled' : 'active';

        if (!username || username.length < 3) {
          return res.status(400).json({ error: 'Username must be at least 3 characters.' });
        }
        if (recoveryEmail && !isValidEmail(recoveryEmail)) {
          return res.status(400).json({ error: 'Please provide a valid recovery email address.' });
        }
        if (password && (password.length < 8 || password.length > 128)) {
          return res.status(400).json({ error: 'Password must be 8-128 characters if provided.' });
        }

        const [member] = await db.select().from(members).where(eq(members.id, memberId)).limit(1);
        if (!member) {
          return res.status(404).json({ error: 'Member not found.' });
        }

        const targetIsSuperAdmin = await memberHasSuperAdminRole(db, memberId);
        const superAdminCheck = validateSuperAdminMutation({
          action: 'account_update',
          targetIsSuperAdmin,
          targetMemberId: memberId,
          actorMemberId: auth.memberId,
          actorRoles: auth.roles,
          requestedStatus: status,
        });
        if (!superAdminCheck.allowed) {
          return res.status(superAdminCheck.status).json({ error: superAdminCheck.error });
        }

        const result = await db.transaction(async (tx) => {
          const [existing] = await tx
            .select()
            .from(userAccounts)
            .where(eq(userAccounts.memberId, memberId))
            .limit(1);

          if (existing) {
            const shouldBumpTokenVersion =
              Boolean(password) || status === 'disabled' || username !== existing.username;
            const [updated] = await tx
              .update(userAccounts)
              .set({
                username,
                recoveryEmail: recoveryEmail ?? existing.recoveryEmail,
                passwordHash: password ? hashPassword(password) : existing.passwordHash,
                status,
                tokenVersion: shouldBumpTokenVersion
                  ? sql`${userAccounts.tokenVersion} + 1`
                  : existing.tokenVersion,
                updatedAt: new Date(),
                updatedBy: auth.userAccountId,
              })
              .where(eq(userAccounts.id, existing.id))
              .returning();

            await recordAudit(tx, {
              actorUserId: auth.userAccountId,
              actorMemberId: auth.memberId,
              actorUsername: auth.username,
              actorRoleCodes: auth.roles,
              entityType: 'user_account',
              entityId: updated.id,
              action: 'user_account_updated',
              oldValues: { username: existing.username, status: existing.status },
              newValues: { username: updated.username, status: updated.status },
            });
            return updated;
          }

          const [created] = await tx
            .insert(userAccounts)
            .values({
              memberId,
              username,
              recoveryEmail: recoveryEmail || member.email || null,
              passwordHash: password ? hashPassword(password) : null,
              status,
              createdBy: auth.userAccountId,
              updatedBy: auth.userAccountId,
            })
            .returning();

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'user_account',
            entityId: created.id,
            action: 'user_account_created',
            newValues: { memberId, username: created.username, status: created.status },
          });
          return created;
        });

        return res.json({
          account: {
            id: result.id,
            memberId: result.memberId,
            username: result.username,
            recoveryEmail: result.recoveryEmail,
            status: result.status,
          },
        });
      } catch (error: any) {
        if (String(error?.code) === '23505') {
          return res.status(409).json({ error: 'Username is already taken.' });
        }
        console.error('Account linking failed:', error);
        return res.status(500).json({ error: 'Failed to provision user account.' });
      }
    }
  );

  router.put(
    '/members/:id/roles',
    requireAuth,
    requireRole('admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const memberId = String(req.params.id || '').trim();
        if (!isValidUuid(memberId)) {
          return res.status(400).json({ error: 'Invalid member ID.' });
        }
        const rawRequestedRoles = Array.isArray(req.body?.roles)
          ? (req.body.roles as unknown[]).map((c) => String(c || '').trim())
          : [];

        const [member] = await db.select().from(members).where(eq(members.id, memberId)).limit(1);
        if (!member) {
          return res.status(404).json({ error: 'Member not found.' });
        }

        const targetIsSuperAdmin = await memberHasSuperAdminRole(db, memberId);
        const superAdminCheck = validateSuperAdminMutation({
          action: 'roles_update',
          targetIsSuperAdmin,
          targetMemberId: memberId,
          actorMemberId: auth.memberId,
          actorRoles: auth.roles,
          requestedRoles: rawRequestedRoles,
        });
        if (!superAdminCheck.allowed) {
          return res.status(superAdminCheck.status).json({ error: superAdminCheck.error });
        }

        const assignableSet = new Set<string>(ASSIGNABLE_ROLE_CODES);
        const requestedCodes = Array.from(
          new Set(rawRequestedRoles.filter((c) => assignableSet.has(c)))
        );
        const finalPersistedCodes = targetIsSuperAdmin
          ? Array.from(new Set(['super_admin', ...requestedCodes]))
          : requestedCodes;

        await db.transaction(async (tx) => {
          const prevRoles = await tx
            .select({ code: roles.code })
            .from(memberRoles)
            .innerJoin(roles, eq(memberRoles.roleId, roles.id))
            .where(eq(memberRoles.memberId, memberId));

          const hadAdmin = prevRoles.some((r) => r.code === 'admin');
          if (hadAdmin && !finalPersistedCodes.includes('admin')) {
            const [otherAdminsRow] = await tx
              .select({ count: sql<number>`COUNT(*)::int` })
              .from(memberRoles)
              .innerJoin(roles, eq(memberRoles.roleId, roles.id))
              .innerJoin(members, eq(memberRoles.memberId, members.id))
              .where(
                and(
                  eq(roles.code, 'admin'),
                  eq(members.status, 'active'),
                  sql`${memberRoles.memberId} <> ${memberId}`
                )
              );
            if ((otherAdminsRow?.count ?? 0) < 1) {
              throw Object.assign(
                new Error('Cannot remove the last active administrator role.'),
                { statusCode: 409 }
              );
            }
          }

          await tx.delete(memberRoles).where(eq(memberRoles.memberId, memberId));

          if (finalPersistedCodes.length > 0) {
            const roleRows = await tx
              .select()
              .from(roles)
              .where(inArray(roles.code, finalPersistedCodes));
            for (const r of roleRows) {
              await tx.insert(memberRoles).values({
                memberId,
                roleId: r.id,
                assignedBy: auth.userAccountId,
              });
            }
          }

          await tx
            .update(userAccounts)
            .set({
              tokenVersion: sql`${userAccounts.tokenVersion} + 1`,
              updatedAt: new Date(),
              updatedBy: auth.userAccountId,
            })
            .where(eq(userAccounts.memberId, memberId));

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'member_roles',
            entityId: memberId,
            action: 'roles_updated',
            oldValues: { roles: prevRoles.map((r) => r.code) },
            newValues: { roles: finalPersistedCodes },
          });
        });

        return res.json({ roles: finalPersistedCodes });
      } catch (error: any) {
        const status = error?.statusCode || 500;
        if (status === 500) console.error('Role update failed:', error);
        return res.status(status).json({ error: error?.message || 'Failed to update roles.' });
      }
    }
  );

  // Admin-issued short-lived password reset token for offline / no-email member recovery
  router.post(
    '/admin/members/:id/reset-token',
    requireAuth,
    requireRole('admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const memberId = String(req.params.id || '').trim();
        if (!isValidUuid(memberId)) {
          return res.status(400).json({ error: 'Invalid member ID.' });
        }

        const targetIsSuperAdmin = await memberHasSuperAdminRole(db, memberId);
        const superAdminCheck = validateSuperAdminMutation({
          action: 'reset_token',
          targetIsSuperAdmin,
          targetMemberId: memberId,
          actorMemberId: auth.memberId,
          actorRoles: auth.roles,
        });
        if (!superAdminCheck.allowed) {
          return res.status(superAdminCheck.status).json({ error: superAdminCheck.error });
        }

        const [account] = await db
          .select()
          .from(userAccounts)
          .where(eq(userAccounts.memberId, memberId))
          .limit(1);
        if (!account) {
          return res.status(404).json({ error: 'No login account linked to this member.' });
        }
        if (account.status !== 'active') {
          return res.status(409).json({ error: 'Cannot issue a reset token for a disabled account.' });
        }

        const rawReset = generateSecureResetToken('RST');
        const expiresAt = new Date(Date.now() + 30 * 60_000);

        await db.transaction(async (tx) => {
          await tx
            .update(userAccounts)
            .set({
              resetTokenHash: sha256Hex(rawReset),
              resetTokenExpiresAt: expiresAt,
              updatedAt: new Date(),
              updatedBy: auth.userAccountId,
            })
            .where(eq(userAccounts.id, account.id));

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'user_account',
            entityId: account.id,
            action: 'admin_issued_reset_token',
            newValues: {
              targetUsername: account.username,
              expiresAt: expiresAt.toISOString(),
            },
          });
        });

        return res.json({
          username: account.username,
          resetToken: rawReset,
          expiresAt: expiresAt.toISOString(),
        });
      } catch (error) {
        console.error('Issue reset token failed:', error);
        return res.status(500).json({ error: 'Failed to generate password reset token.' });
      }
    }
  );

  // ============================================================================
  // 5. CONTRIBUTIONS, DUES & PAYMENT VERIFICATION
  // ============================================================================
  router.get('/contributions/dues', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const auth = req.auth!;
      const isPrivileged = auth.roles.some((r) =>
        ['super_admin', 'admin', 'committee_member', 'treasurer', 'auditor'].includes(r)
      );
      const targetMemberId = req.query.memberId ? String(req.query.memberId).trim() : null;
      if (targetMemberId && !isValidUuid(targetMemberId)) {
        return res.status(400).json({ error: 'Invalid member ID filter.' });
      }

      if (!isPrivileged && targetMemberId && targetMemberId !== auth.memberId) {
        return res.status(403).json({ error: 'Cannot view other members dues.' });
      }

      const filterMemberId = isPrivileged ? targetMemberId : auth.memberId;
      if (!isPrivileged && (!filterMemberId || !auth.roles.includes('member'))) {
        return res.json({ dues: [] });
      }

      const memberRoleExistsCondition = sql`EXISTS (
        SELECT 1 FROM member_roles mr
        INNER JOIN roles r ON r.id = mr.role_id
        WHERE mr.member_id = ${contributionDues.memberId} AND r.code = 'member'
      )`;

      const nonContributorExcludedCondition = ne(members.contributionFrequency, 'non_contributor');

      const rows = await db
        .select({
          id: contributionDues.id,
          memberId: contributionDues.memberId,
          memberNumber: members.memberNumber,
          fullNameEn: members.fullNameEn,
          fullNameTa: members.fullNameTa,
          periodStart: contributionDues.periodStart,
          periodEnd: contributionDues.periodEnd,
          dueAmount: contributionDues.dueAmount,
          currencyCode: contributionDues.currencyCode,
          dueDate: contributionDues.dueDate,
          status: contributionDues.status,
        })
        .from(contributionDues)
        .innerJoin(members, eq(contributionDues.memberId, members.id))
        .where(
          filterMemberId
            ? and(
                eq(contributionDues.memberId, filterMemberId),
                memberRoleExistsCondition,
                nonContributorExcludedCondition
              )
            : and(memberRoleExistsCondition, nonContributorExcludedCondition)
        )
        .orderBy(desc(contributionDues.periodStart), members.memberNumber)
        .limit(200);

      return res.json({ dues: rows });
    } catch (error) {
      console.error('Fetch dues failed:', error);
      return res.status(500).json({ error: 'Failed to load contribution dues.' });
    }
  });

  router.post(
    '/contributions/dues/generate',
    requireAuth,
    requireRole('admin', 'committee_member'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const month = String(req.body?.month || new Date().toISOString().slice(0, 7));
        if (!/^\d{4}-\d{2}$/.test(month)) {
          return res.status(400).json({ error: 'Month must be YYYY-MM.' });
        }
        const [yearStr, monthStr] = month.split('-');
        const yearNum = Number(yearStr);
        const monthNum = Number(monthStr);
        const lastDay = new Date(Date.UTC(yearNum, monthNum, 0)).getUTCDate();
        const periodStart = `${month}-01`;
        const periodEnd = `${month}-${String(lastDay).padStart(2, '0')}`;
        const dueDate = `${month}-10`;

        const activeMembers = await db
          .select()
          .from(members)
          .where(
            and(
              eq(members.status, 'active'),
              ne(members.contributionFrequency, 'non_contributor'),
              sql`EXISTS (
                SELECT 1 FROM member_roles mr
                INNER JOIN roles r ON r.id = mr.role_id
                WHERE mr.member_id = ${members.id} AND r.code = 'member'
              )`
            )
          );

        let createdCount = 0;
        await db.transaction(async (tx) => {
          for (const m of activeMembers) {
            if (m.contributionFrequency === 'non_contributor' || Number(m.expectedContributionAmount) <= 0) {
              continue;
            }
            // For yearly contributors, generate only in January (or if explicitly forced)
            if (m.contributionFrequency === 'yearly' && monthNum !== 1 && !req.body?.includeYearly) {
              continue;
            }
            const yPeriodStart = m.contributionFrequency === 'yearly' ? `${yearStr}-01-01` : periodStart;
            const yPeriodEnd = m.contributionFrequency === 'yearly' ? `${yearStr}-12-31` : periodEnd;
            const inserted = await tx
              .insert(contributionDues)
              .values({
                memberId: m.id,
                periodStart: yPeriodStart,
                periodEnd: yPeriodEnd,
                dueAmount: m.expectedContributionAmount,
                currencyCode: m.expectedContributionCurrency,
                dueDate,
                status: 'unpaid',
              })
              .onConflictDoNothing()
              .returning({ id: contributionDues.id });
            if (inserted.length > 0) createdCount++;
          }

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'contribution_dues',
            entityId: auth.userAccountId,
            action: 'dues_generated',
            newValues: { month, createdCount },
          });
        });

        return res.json({ createdCount, month });
      } catch (error) {
        console.error('Generate dues failed:', error);
        return res.status(500).json({ error: 'Failed to generate dues.' });
      }
    }
  );

  router.get('/contributions/recipients', requireAuth, async (_req: AuthedRequest, res) => {
    try {
      const activeMembers = await db
        .select({
          memberId: members.id,
          memberNumber: members.memberNumber,
          fullNameEn: members.fullNameEn,
          fullNameTa: members.fullNameTa,
        })
        .from(members)
        .where(eq(members.status, 'active'))
        .orderBy(asc(members.fullNameEn));

      const roleAssignments = await db
        .select({
          memberId: memberRoles.memberId,
          roleCode: roles.code,
        })
        .from(memberRoles)
        .innerJoin(roles, eq(memberRoles.roleId, roles.id));

      const rolesByMember = new Map<string, string[]>();
      for (const ra of roleAssignments) {
        const list = rolesByMember.get(ra.memberId) || [];
        list.push(ra.roleCode);
        rolesByMember.set(ra.memberId, list);
      }

      const committeeAndTreasurers = activeMembers
        .map((m) => ({
          ...m,
          roles: (rolesByMember.get(m.memberId) || []).filter(
            (r) => r === 'committee_member' || r === 'treasurer'
          ),
        }))
        .filter((m) => m.roles.length > 0);

      return res.json({
        committeeAndTreasurers,
        allMembers: activeMembers,
      });
    } catch (error) {
      console.error('Fetch contribution recipients failed:', error);
      return res.status(500).json({ error: 'Failed to load payment recipient directory.' });
    }
  });

  router.get('/contributions/payments', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const auth = req.auth!;
      const isPrivileged = auth.roles.some((r) =>
        ['super_admin', 'admin', 'committee_member', 'treasurer', 'auditor'].includes(r)
      );
      const statusFilter = req.query.status ? String(req.query.status) : null;
      const duplicatesOnly = req.query.duplicatesOnly === 'true' || statusFilter === 'duplicates';
      const targetMemberId = req.query.memberId ? String(req.query.memberId).trim() : null;
      if (targetMemberId && !isValidUuid(targetMemberId)) {
        return res.status(400).json({ error: 'Invalid member ID filter.' });
      }

      if (!isPrivileged && targetMemberId && targetMemberId !== auth.memberId) {
        return res.status(403).json({ error: 'Cannot view other members payment history.' });
      }

      const conditions = [];
      if (!isPrivileged) {
        if (!auth.memberId) return res.json({ payments: [], duplicateCount: 0 });
        conditions.push(eq(paymentSubmissions.memberId, auth.memberId));
      } else if (targetMemberId) {
        conditions.push(eq(paymentSubmissions.memberId, targetMemberId));
      }
      if (statusFilter && statusFilter !== 'duplicates') {
        conditions.push(eq(paymentSubmissions.status, statusFilter));
      }

      const rows = await db
        .select({
          id: paymentSubmissions.id,
          memberId: paymentSubmissions.memberId,
          memberNumber: members.memberNumber,
          memberNameEn: members.fullNameEn,
          memberNameTa: members.fullNameTa,
          contributionDueId: paymentSubmissions.contributionDueId,
          submittedByUserId: paymentSubmissions.submittedByUserId,
          collectedByMemberId: paymentSubmissions.collectedByMemberId,
          collectedByUserId: paymentSubmissions.collectedByUserId,
          paymentDate: paymentSubmissions.paymentDate,
          amount: paymentSubmissions.amount,
          currencyCode: paymentSubmissions.currencyCode,
          paymentMethod: paymentSubmissions.paymentMethod,
          transactionReference: paymentSubmissions.transactionReference,
          notes: paymentSubmissions.notes,
          status: paymentSubmissions.status,
          approvedByUserId: paymentSubmissions.approvedByUserId,
          approvedAt: paymentSubmissions.approvedAt,
          rejectionReason: paymentSubmissions.rejectionReason,
          fundTransactionId: paymentSubmissions.fundTransactionId,
          createdAt: paymentSubmissions.createdAt,
        })
        .from(paymentSubmissions)
        .innerJoin(members, eq(paymentSubmissions.memberId, members.id))
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(paymentSubmissions.createdAt))
        .limit(200);

      const collectorIds = Array.from(
        new Set(rows.map((r) => r.collectedByMemberId).filter((id): id is string => Boolean(id)))
      );
      const collectorRows =
        collectorIds.length > 0
          ? await db
              .select({
                id: members.id,
                memberNumber: members.memberNumber,
                fullNameEn: members.fullNameEn,
                fullNameTa: members.fullNameTa,
              })
              .from(members)
              .where(inArray(members.id, collectorIds))
          : [];
      const collectorMap = new Map(collectorRows.map((c) => [c.id, c]));

      // Compute duplicate detection across all active (pending + approved) submissions
      const activeScopeConditions = [inArray(paymentSubmissions.status, ['pending', 'approved'])];
      if (!isPrivileged && auth.memberId) {
        activeScopeConditions.push(eq(paymentSubmissions.memberId, auth.memberId));
      } else if (targetMemberId) {
        activeScopeConditions.push(eq(paymentSubmissions.memberId, targetMemberId));
      }

      const activeRows = await db
        .select({
          id: paymentSubmissions.id,
          memberId: paymentSubmissions.memberId,
          paymentDate: paymentSubmissions.paymentDate,
          amount: paymentSubmissions.amount,
          currencyCode: paymentSubmissions.currencyCode,
          transactionReference: paymentSubmissions.transactionReference,
        })
        .from(paymentSubmissions)
        .where(and(...activeScopeConditions));

      const signatureCounts = new Map<string, number>();
      const refCounts = new Map<string, number>();
      for (const a of activeRows) {
        const sigKey = `${a.memberId}|${a.paymentDate}|${Number(a.amount).toFixed(2)}|${a.currencyCode}`;
        signatureCounts.set(sigKey, (signatureCounts.get(sigKey) || 0) + 1);
        const normRef = a.transactionReference.trim().toLowerCase().replace(/\s+/g, '');
        if (normRef && normRef !== 'cash') {
          const refKey = `${normRef}|${a.currencyCode}`;
          refCounts.set(refKey, (refCounts.get(refKey) || 0) + 1);
        }
      }

      const isAdmin = hasAdminRole(auth.roles);
      const isCommittee = auth.roles.includes('committee_member');
      const isSso = auth.authMethod === 'sso';

      const enriched = rows.map((r) => {
        const isActive = r.status === 'pending' || r.status === 'approved';
        const sigKey = `${r.memberId}|${r.paymentDate}|${Number(r.amount).toFixed(2)}|${r.currencyCode}`;
        const normRef = r.transactionReference.trim().toLowerCase().replace(/\s+/g, '');
        const refKey = normRef && normRef !== 'cash' ? `${normRef}|${r.currencyCode}` : '';
        const isPotentialDuplicate =
          isActive &&
          ((signatureCounts.get(sigKey) || 0) > 1 ||
            (refKey !== '' && (refCounts.get(refKey) || 0) > 1));
        const collector = r.collectedByMemberId ? collectorMap.get(r.collectedByMemberId) : undefined;

        return {
          ...r,
          collectedByMemberNumber: collector?.memberNumber || null,
          collectedByNameEn: collector?.fullNameEn || null,
          collectedByNameTa: collector?.fullNameTa || null,
          isPotentialDuplicate,
          canApprove:
            isSso &&
            r.status === 'pending' &&
            (isAdmin || (isCommittee && r.submittedByUserId !== auth.userAccountId)),
          canDeleteDuplicate:
            isSso && isAdmin && ['pending', 'approved', 'rejected'].includes(r.status),
        };
      });

      const duplicateCount = enriched.filter((r) => r.isPotentialDuplicate).length;
      const filteredRows = duplicatesOnly
        ? enriched.filter((r) => r.isPotentialDuplicate)
        : enriched;

      const ids = filteredRows.map((r) => r.id);
      const attList =
        ids.length > 0
          ? await db
              .select({
                id: attachments.id,
                entityId: attachments.entityId,
                fileName: attachments.fileName,
                mimeType: attachments.mimeType,
                sizeBytes: attachments.sizeBytes,
              })
              .from(attachments)
              .where(
                and(
                  eq(attachments.entityType, 'payment_submission'),
                  inArray(attachments.entityId, ids)
                )
              )
          : [];

      const attMap = new Map<string, typeof attList>();
      for (const a of attList) {
        const list = attMap.get(a.entityId) || [];
        list.push(a);
        attMap.set(a.entityId, list);
      }

      return res.json({
        duplicateCount,
        payments: filteredRows.map((r) => ({
          ...r,
          attachments: attMap.get(r.id) || [],
        })),
      });
    } catch (error) {
      console.error('Fetch payments failed:', error);
      return res.status(500).json({ error: 'Failed to load payment submissions.' });
    }
  });

  router.post('/contributions/payments', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const auth = req.auth!;
      if (!(await checkDistributedRateLimit(`pay-submit:${auth.userAccountId}`, 30, 15 * 60_000))) {
        return res.status(429).json({ error: 'Too many contribution submissions. Please wait and retry.' });
      }
      const body = req.body || {};
      const canRecordForOthers =
        auth.authMethod === 'sso' &&
        auth.roles.some((r) => ['super_admin', 'admin', 'committee_member'].includes(r));
      if (
        body.memberId &&
        String(body.memberId) !== auth.memberId &&
        auth.authMethod !== 'sso' &&
        auth.roles.some((r) => ['super_admin', 'admin', 'committee_member'].includes(r))
      ) {
        return res.status(403).json({
          error: 'Recording collections for other members requires Google SSO sign-in.',
          code: 'SSO_REQUIRED',
        });
      }
      const targetMemberId =
        canRecordForOthers && body.memberId ? String(body.memberId).trim() : auth.memberId;

      if (!targetMemberId) {
        return res.status(400).json({ error: 'No linked member record for this submission.' });
      }
      if (!isValidUuid(targetMemberId)) {
        return res.status(400).json({ error: 'Invalid member ID.' });
      }

      const [targetMemberRow] = await db
        .select({
          id: members.id,
          memberNumber: members.memberNumber,
          fullNameEn: members.fullNameEn,
        })
        .from(members)
        .where(eq(members.id, targetMemberId))
        .limit(1);
      if (!targetMemberRow) {
        return res.status(404).json({ error: 'Target member not found.' });
      }

      const [memberRoleCheck] = await db
        .select({ code: roles.code })
        .from(memberRoles)
        .innerJoin(roles, eq(memberRoles.roleId, roles.id))
        .where(and(eq(memberRoles.memberId, targetMemberId), eq(roles.code, 'member')))
        .limit(1);
      if (!memberRoleCheck) {
        return res.status(403).json({
          error: 'Only users assigned the Member role are eligible for member contribution payments and dues.',
        });
      }

      const amountNum = Number(body.amount);
      const currencyCode = isValidCurrency(body.currencyCode) ? body.currencyCode : 'INR';
      const paymentDate = String(body.paymentDate || new Date().toISOString().slice(0, 10));
      const paymentMethod = String(body.paymentMethod || 'bank_transfer');
      const transactionReference = String(body.transactionReference || '').trim();
      const notes = String(body.notes || '').trim() || null;
      const contributionDueId = body.contributionDueId ? String(body.contributionDueId).trim() : null;
      const confirmDuplicate = body.confirmDuplicate === true;
      const rawCollectedByMemberId = body.collectedByMemberId
        ? String(body.collectedByMemberId).trim()
        : null;

      let collectedByMemberId: string | null = null;
      let collectedByUserId: string | null = null;
      let notifyRecipientForPayment = false;

      if (rawCollectedByMemberId) {
        if (!isValidUuid(rawCollectedByMemberId)) {
          return res.status(400).json({ error: 'Invalid payment recipient member ID.' });
        }
        const [collectorMember] = await db
          .select({ id: members.id, status: members.status })
          .from(members)
          .where(and(eq(members.id, rawCollectedByMemberId), eq(members.status, 'active')))
          .limit(1);
        if (!collectorMember) {
          return res.status(404).json({ error: 'Selected payment recipient member was not found or is inactive.' });
        }
        collectedByMemberId = collectorMember.id;

        const [collectorAccount] = await db
          .select({ id: userAccounts.id, status: userAccounts.status })
          .from(userAccounts)
          .where(and(eq(userAccounts.memberId, collectorMember.id), eq(userAccounts.status, 'active')))
          .limit(1);
        if (collectorAccount) {
          collectedByUserId = collectorAccount.id;
          const collectorRoles = await db
            .select({ code: roles.code })
            .from(memberRoles)
            .innerJoin(roles, eq(memberRoles.roleId, roles.id))
            .where(eq(memberRoles.memberId, collectorMember.id));
          notifyRecipientForPayment =
            collectorAccount.id !== auth.userAccountId &&
            collectorRoles.some((r) =>
              ['committee_member', 'treasurer', 'admin'].includes(r.code)
            );
        }
      }

      if (contributionDueId) {
        if (!isValidUuid(contributionDueId)) {
          return res.status(400).json({ error: 'Invalid contribution due ID.' });
        }
        const [dueRow] = await db
          .select({ id: contributionDues.id, memberId: contributionDues.memberId })
          .from(contributionDues)
          .where(eq(contributionDues.id, contributionDueId))
          .limit(1);
        if (!dueRow) {
          return res.status(404).json({ error: 'Contribution due not found.' });
        }
        if (dueRow.memberId !== targetMemberId) {
          return res.status(403).json({
            error: 'Forbidden: Contribution due does not belong to the selected member.',
          });
        }
      }

      if (!isValidIsoDate(paymentDate)) {
        return res.status(400).json({ error: 'Payment date must be in YYYY-MM-DD format.' });
      }
      if (!Number.isFinite(amountNum) || amountNum <= 0 || !transactionReference) {
        return res.status(400).json({
          error: 'Positive payment amount and transaction reference are required.',
        });
      }

      // Duplicate payment reference check (FR-CON-010 / TC-PAY-015)
      if (paymentMethod !== 'cash') {
        const dup = await db
          .select({ id: paymentSubmissions.id })
          .from(paymentSubmissions)
          .where(
            and(
              sql`LOWER(${paymentSubmissions.transactionReference}) = ${transactionReference.toLowerCase()}`,
              eq(paymentSubmissions.currencyCode, currencyCode),
              inArray(paymentSubmissions.status, ['pending', 'approved'])
            )
          )
          .limit(1);
        if (dup.length > 0) {
          return res.status(409).json({
            error: `Duplicate transaction reference "${transactionReference}" already exists for ${currencyCode}.`,
          });
        }
      }

      // Potential duplicate safeguard across cash & non-cash (same member + date + amount + currency)
      if (!confirmDuplicate) {
        const sameSignature = await db
          .select({ id: paymentSubmissions.id })
          .from(paymentSubmissions)
          .where(
            and(
              eq(paymentSubmissions.memberId, targetMemberId),
              eq(paymentSubmissions.paymentDate, paymentDate),
              eq(paymentSubmissions.amount, amountNum.toFixed(2)),
              eq(paymentSubmissions.currencyCode, currencyCode),
              inArray(paymentSubmissions.status, ['pending', 'approved'])
            )
          )
          .limit(1);
        if (sameSignature.length > 0) {
          return res.status(409).json({
            code: 'POTENTIAL_DUPLICATE',
            error: `A ${currencyCode} ${amountNum.toFixed(2)} submission for ${paymentDate} already exists for this member. Confirm if intentional.`,
          });
        }
      }

      let attachmentData: ReturnType<typeof validateAttachmentPayload> = null;
      if (body.attachment) {
        attachmentData = validateAttachmentPayload(body.attachment);
      }

      const pushPayload: { userIds: string[]; title: string; body: string; entityId: string } | null =
        await (async () => {
          return null;
        })();

      const uploadedGcsKeys: string[] = [];
      let createdResult;
      try {
        createdResult = await db.transaction(async (tx) => {
          const [submission] = await tx
            .insert(paymentSubmissions)
            .values({
              memberId: targetMemberId,
              contributionDueId,
              submittedByUserId: auth.userAccountId,
              collectedByMemberId,
              collectedByUserId,
              paymentDate,
              amount: amountNum.toFixed(2),
              currencyCode,
              paymentMethod,
              transactionReference,
              notes,
              status: 'pending',
              createdBy: auth.userAccountId,
              updatedBy: auth.userAccountId,
            })
            .returning();

          if (attachmentData) {
            await insertAttachmentRecord(tx, {
              entityType: 'payment_submission',
              entityId: submission.id,
              ...attachmentData,
              uploadedByUserId: auth.userAccountId,
              uploadedKeysTracker: uploadedGcsKeys,
            });
          }

        let recipientPush: { title: string; body: string } | null = null;
        if (notifyRecipientForPayment && collectedByUserId) {
          const titleEn = `Payment Handover · ${currencyCode} ${submission.amount}`;
          const titleTa = `சந்தா ஒப்படைப்பு · ${currencyCode} ${submission.amount}`;
          const messageEn = `${targetMemberRow.fullNameEn} (${targetMemberRow.memberNumber}) recorded handing ${currencyCode} ${submission.amount} to you. Please review & approve.`;
          const messageTa = `${targetMemberRow.fullNameEn} (${targetMemberRow.memberNumber}) உங்களிடம் ${currencyCode} ${submission.amount} வழங்கியதாகப் பதிவு செய்துள்ளார். சரிபார்த்து ஒப்புதல் அளிக்கவும்.`;

          await tx.insert(notifications).values({
            recipientUserId: collectedByUserId,
            recipientMemberId: collectedByMemberId,
            type: 'payment_collection_assigned',
            entityType: 'payment_submission',
            entityId: submission.id,
            requestNumber: transactionReference,
            titleEn,
            titleTa,
            messageEn,
            messageTa,
          });
          recipientPush = { title: titleEn, body: messageEn };
        }

        await recordAudit(tx, {
          actorUserId: auth.userAccountId,
          actorMemberId: auth.memberId,
          actorUsername: auth.username,
          actorRoleCodes: auth.roles,
          entityType: 'payment_submission',
          entityId: submission.id,
          action: 'payment_submitted',
          newValues: {
            memberId: targetMemberId,
            collectedByMemberId,
            amount: submission.amount,
            currencyCode,
            transactionReference,
            status: 'pending',
          },
        });

          return { submission, recipientPush };
        });
      } catch (txErr) {
        for (const key of uploadedGcsKeys) {
          void deleteObjectFromGcs(key);
        }
        throw txErr;
      }

      void pushPayload;
      if (createdResult.recipientPush && collectedByUserId) {
        void sendWebPushToUsers([collectedByUserId], {
          title: createdResult.recipientPush.title,
          body: createdResult.recipientPush.body,
          url: '/',
          tag: `payment-${createdResult.submission.id}`,
          entityType: 'payment_submission',
          entityId: createdResult.submission.id,
        });
      }

      return res.status(201).json({ payment: createdResult.submission });
    } catch (error: any) {
      console.error('Payment submission failed:', error);
      return res.status(400).json({ error: error.message || 'Failed to submit payment.' });
    }
  });

  router.post(
    '/contributions/payments/approve-all',
    requireAuth,
    requireRole('admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        if (!(await checkDistributedRateLimit(`pay-approve:${auth.userAccountId}`, 60, 15 * 60_000))) {
          return res.status(429).json({ error: 'Too many approval actions. Please wait and retry.' });
        }
        const overrideReason =
          String(req.body?.overrideReason || '').trim() || 'Admin bulk approval of pending payment registers';

        const result = await db.transaction(async (tx) => {
          const pendingRows = await tx.execute(
            sql`SELECT * FROM payment_submissions WHERE status = 'pending' ORDER BY created_at ASC FOR UPDATE`
          );

          const approvedTransactions: string[] = [];
          let skippedSelfSubmitted = 0;
          for (const rawRow of pendingRows.rows) {
            const row = rawRow as Record<string, any>;
            const submissionId = String(row.id);
            if (row.submitted_by_user_id && row.submitted_by_user_id === auth.userAccountId) {
              await recordAudit(tx, {
                actorUserId: auth.userAccountId,
                actorMemberId: auth.memberId,
                actorUsername: auth.username,
                actorRoleCodes: auth.roles,
                entityType: 'payment_submission',
                entityId: submissionId,
                action: 'payment_self_approval_blocked',
                reason: 'Separation of duties violation in bulk approval',
              });
              skippedSelfSubmitted += 1;
              continue;
            }
            const amountMinor = toMinorUnits(row.amount);
            const currencyCode = row.currency_code as 'INR' | 'AED';
            const rate = currencyCode === 'INR' ? 1 : DEFAULT_AED_TO_INR_REPORTING_RATE;
            const functionalInrMinor = Math.round(amountMinor * rate);
            const assetCode =
              currencyCode === 'AED' ? '1030' : row.payment_method === 'cash' ? '1020' : '1010';
            const incomeCode = currencyCode === 'AED' ? '4020' : '4010';

            const posted = await postBalancedTransaction(tx, {
              transactionType: 'contribution_receipt',
              transactionDate: row.payment_date,
              referenceType: 'payment_submission',
              referenceId: submissionId,
              description: `Verified contribution (${currencyCode} ${row.amount}) · Ref ${row.transaction_reference}`,
              idempotencyKey: `pay-approve-${submissionId}`,
              postedByUserId: auth.userAccountId,
              lines: [
                {
                  accountCode: assetCode,
                  side: 'debit',
                  transactionAmountMinor: amountMinor,
                  functionalAmountInrMinor: functionalInrMinor,
                  exchangeRateToInr: rate,
                },
                {
                  accountCode: incomeCode,
                  side: 'credit',
                  transactionAmountMinor: amountMinor,
                  functionalAmountInrMinor: functionalInrMinor,
                  exchangeRateToInr: rate,
                },
              ],
            });

            await tx
              .update(paymentSubmissions)
              .set({
                status: 'approved',
                approvedByUserId: auth.userAccountId,
                approvedAt: new Date(),
                fundTransactionId: posted.transactionId,
                updatedAt: new Date(),
                updatedBy: auth.userAccountId,
              })
              .where(eq(paymentSubmissions.id, submissionId));

            if (row.contribution_due_id) {
              const [due] = await tx
                .select()
                .from(contributionDues)
                .where(eq(contributionDues.id, row.contribution_due_id))
                .limit(1);
              if (due) {
                const paidRows = await tx
                  .select({ total: sql<string>`COALESCE(SUM(${paymentSubmissions.amount}), 0)` })
                  .from(paymentSubmissions)
                  .where(
                    and(
                      eq(paymentSubmissions.contributionDueId, due.id),
                      eq(paymentSubmissions.status, 'approved')
                    )
                  );
                const totalPaidMinor = toMinorUnits(paidRows[0]?.total ?? 0);
                const dueMinor = toMinorUnits(due.dueAmount);
                const nextDueStatus = totalPaidMinor >= dueMinor ? 'paid' : 'partially_paid';
                await tx
                  .update(contributionDues)
                  .set({ status: nextDueStatus, updatedAt: new Date() })
                  .where(eq(contributionDues.id, due.id));
              }
            }

            await recordAudit(tx, {
              actorUserId: auth.userAccountId,
              actorMemberId: auth.memberId,
              actorUsername: auth.username,
              actorRoleCodes: auth.roles,
              entityType: 'payment_submission',
              entityId: submissionId,
              fundTransactionId: posted.transactionId,
              action: 'payment_approved',
              oldValues: { status: 'pending' },
              newValues: {
                status: 'approved',
                amount: row.amount,
                currencyCode,
                transactionNumber: posted.transactionNumber,
                bulkApprovedByAdmin: true,
              },
              reason: overrideReason,
            });

            approvedTransactions.push(posted.transactionNumber);
          }

          return {
            approvedCount: approvedTransactions.length,
            skippedSelfSubmitted,
            transactionNumbers: approvedTransactions,
          };
        });

        return res.json(result);
      } catch (error: any) {
        const code = error.statusCode || 500;
        if (code === 500) console.error('Bulk approve payments failed:', error);
        return res.status(code).json({ error: error.message || 'Bulk approval failed.' });
      }
    }
  );

  router.post(
    '/contributions/payments/:id/approve',
    requireAuth,
    requireRole('committee_member', 'admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        if (!(await checkDistributedRateLimit(`pay-approve:${auth.userAccountId}`, 60, 15 * 60_000))) {
          return res.status(429).json({ error: 'Too many approval actions. Please wait and retry.' });
        }
        const submissionId = String(req.params.id || '').trim();
        if (!isValidUuid(submissionId)) {
          return res.status(400).json({ error: 'Invalid payment submission ID.' });
        }
        const idempotencyKey = String(req.body?.idempotencyKey || `pay-approve-${submissionId}`);
        const isAdmin = hasAdminRole(auth.roles);
        const isCommittee = auth.roles.includes('committee_member');
        const overrideReason =
          String(req.body?.overrideReason || '').trim() ||
          (isAdmin && !isCommittee ? 'Admin verification approval' : '');

        const result = await db.transaction(async (tx) => {
          // Lock payment row for update
          const lockedRows = await tx.execute(
            sql`SELECT * FROM payment_submissions WHERE id = ${submissionId} FOR UPDATE`
          );
          const row = lockedRows.rows[0] as Record<string, any> | undefined;
          if (!row) {
            throw Object.assign(new Error('Payment submission not found.'), { statusCode: 404 });
          }

          // Idempotent retry if already approved with same transaction
          if (row.status === 'approved' && row.fund_transaction_id) {
            return {
              alreadyApproved: true,
              fundTransactionId: row.fund_transaction_id as string,
            };
          }

          if (row.status !== 'pending') {
            throw Object.assign(new Error(`Payment is already ${row.status}.`), { statusCode: 409 });
          }

          // BR-005: Non-admin committee creator cannot approve their own payment submission; Admin can approve all payment registers.
          if (
            !isAdmin &&
            (row.submitted_by_user_id === auth.userAccountId || row.created_by === auth.userAccountId)
          ) {
            await recordAudit(tx, {
              actorUserId: auth.userAccountId,
              actorMemberId: auth.memberId,
              actorUsername: auth.username,
              actorRoleCodes: auth.roles,
              entityType: 'payment_submission',
              entityId: submissionId,
              action: 'payment_self_approval_blocked',
              reason: 'Separation of duties violation',
            });
            throw Object.assign(
              new Error('Separation of duties: payment creator cannot approve their own record.'),
              { statusCode: 403 }
            );
          }

          const amountMinor = toMinorUnits(row.amount);
          const currencyCode = row.currency_code as 'INR' | 'AED';
          const rate = currencyCode === 'INR' ? 1 : DEFAULT_AED_TO_INR_REPORTING_RATE;
          const functionalInrMinor = Math.round(amountMinor * rate);
          const assetCode =
            currencyCode === 'AED' ? '1030' : row.payment_method === 'cash' ? '1020' : '1010';
          const incomeCode = currencyCode === 'AED' ? '4020' : '4010';

          const posted = await postBalancedTransaction(tx, {
            transactionType: 'contribution_receipt',
            transactionDate: row.payment_date,
            referenceType: 'payment_submission',
            referenceId: submissionId,
            description: `Verified contribution (${currencyCode} ${row.amount}) · Ref ${row.transaction_reference}`,
            idempotencyKey,
            postedByUserId: auth.userAccountId,
            lines: [
              {
                accountCode: assetCode,
                side: 'debit',
                transactionAmountMinor: amountMinor,
                functionalAmountInrMinor: functionalInrMinor,
                exchangeRateToInr: rate,
              },
              {
                accountCode: incomeCode,
                side: 'credit',
                transactionAmountMinor: amountMinor,
                functionalAmountInrMinor: functionalInrMinor,
                exchangeRateToInr: rate,
              },
            ],
          });

          await tx
            .update(paymentSubmissions)
            .set({
              status: 'approved',
              approvedByUserId: auth.userAccountId,
              approvedAt: new Date(),
              fundTransactionId: posted.transactionId,
              updatedAt: new Date(),
              updatedBy: auth.userAccountId,
            })
            .where(eq(paymentSubmissions.id, submissionId));

          // Update linked due status if applicable (supports partial payments & installments)
          if (row.contribution_due_id) {
            const [due] = await tx
              .select()
              .from(contributionDues)
              .where(eq(contributionDues.id, row.contribution_due_id))
              .limit(1);
            if (due) {
              const paidRows = await tx
                .select({ total: sql<string>`COALESCE(SUM(${paymentSubmissions.amount}), 0)` })
                .from(paymentSubmissions)
                .where(
                  and(
                    eq(paymentSubmissions.contributionDueId, due.id),
                    eq(paymentSubmissions.status, 'approved')
                  )
                );
              const totalPaidMinor = toMinorUnits(paidRows[0]?.total ?? 0);
              const dueMinor = toMinorUnits(due.dueAmount);
              const nextDueStatus = totalPaidMinor >= dueMinor ? 'paid' : 'partially_paid';
              await tx
                .update(contributionDues)
                .set({ status: nextDueStatus, updatedAt: new Date() })
                .where(eq(contributionDues.id, due.id));
            }
          }

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'payment_submission',
            entityId: submissionId,
            fundTransactionId: posted.transactionId,
            action: 'payment_approved',
            oldValues: { status: 'pending' },
            newValues: {
              status: 'approved',
              amount: row.amount,
              currencyCode,
              transactionNumber: posted.transactionNumber,
            },
            reason:
              overrideReason ||
              (isAdmin && row.submitted_by_user_id === auth.userAccountId
                ? 'Admin self-recorded payment approval'
                : null),
          });

          return {
            alreadyApproved: false,
            fundTransactionId: posted.transactionId,
            transactionNumber: posted.transactionNumber,
          };
        });

        return res.json(result);
      } catch (error: any) {
        const code = error.statusCode || 500;
        if (code === 500) console.error('Approve payment failed:', error);
        return res.status(code).json({ error: error.message || 'Failed to approve payment.' });
      }
    }
  );

  router.post(
    '/contributions/payments/:id/reject',
    requireAuth,
    requireRole('committee_member', 'admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const submissionId = String(req.params.id || '').trim();
        if (!isValidUuid(submissionId)) {
          return res.status(400).json({ error: 'Invalid payment submission ID.' });
        }
        const reason = String(req.body?.reason || '').trim();
        if (!reason) {
          return res.status(400).json({ error: 'Rejection reason is required.' });
        }

        await db.transaction(async (tx) => {
          const lockedRows = await tx.execute(
            sql`SELECT * FROM payment_submissions WHERE id = ${submissionId} FOR UPDATE`
          );
          const existing = lockedRows.rows[0] as Record<string, any> | undefined;
          if (!existing) {
            throw Object.assign(new Error('Payment submission not found.'), { statusCode: 404 });
          }
          if (existing.status !== 'pending') {
            throw Object.assign(new Error(`Payment is already ${existing.status}.`), {
              statusCode: 409,
            });
          }

          await tx
            .update(paymentSubmissions)
            .set({
              status: 'rejected',
              rejectionReason: reason,
              approvedByUserId: auth.userAccountId,
              approvedAt: new Date(),
              updatedAt: new Date(),
              updatedBy: auth.userAccountId,
            })
            .where(eq(paymentSubmissions.id, submissionId));

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'payment_submission',
            entityId: submissionId,
            action: 'payment_rejected',
            oldValues: { status: 'pending' },
            newValues: { status: 'rejected' },
            reason,
          });
        });

        return res.json({ status: 'rejected' });
      } catch (error: any) {
        return res.status(error.statusCode || 500).json({ error: error.message || 'Rejection failed.' });
      }
    }
  );

  // Admin-only duplicate transaction removal / safe ledger reversal
  router.delete(
    '/contributions/payments/:id',
    requireAuth,
    requireRole('admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const submissionId = String(req.params.id);
        if (!isValidUuid(submissionId)) {
          return res.status(404).json({ error: 'Payment submission not found.' });
        }

        const reason = String(req.body?.reason || req.query?.reason || '').trim();
        if (!reason) {
          return res.status(400).json({ error: 'Reason for removing duplicate is required.' });
        }

        const result = await db.transaction(async (tx) => {
          const lockedRows = await tx.execute(
            sql`SELECT * FROM payment_submissions WHERE id = ${submissionId} FOR UPDATE`
          );
          const row = lockedRows.rows[0] as Record<string, any> | undefined;
          if (!row) {
            throw Object.assign(new Error('Payment submission not found.'), { statusCode: 404 });
          }

          // Case 1: Unposted submission (pending, rejected, cancelled without ledger transaction)
          if (!row.fund_transaction_id && row.status !== 'approved') {
            await tx
              .delete(attachments)
              .where(
                and(
                  eq(attachments.entityType, 'payment_submission'),
                  eq(attachments.entityId, submissionId)
                )
              );

            await tx.delete(paymentSubmissions).where(eq(paymentSubmissions.id, submissionId));

            await recordAudit(tx, {
              actorUserId: auth.userAccountId,
              actorMemberId: auth.memberId,
              actorUsername: auth.username,
              actorRoleCodes: auth.roles,
              entityType: 'payment_submission',
              entityId: submissionId,
              action: 'payment_duplicate_deleted',
              oldValues: {
                memberId: row.member_id,
                paymentDate: row.payment_date,
                amount: row.amount,
                currencyCode: row.currency_code,
                paymentMethod: row.payment_method,
                transactionReference: row.transaction_reference,
                status: row.status,
              },
              reason,
            });

            return { mode: 'deleted', status: 'deleted' };
          }

          // Case 2: Approved submission already posted to immutable double-entry ledger
          if (row.status !== 'approved' || !row.fund_transaction_id) {
            throw Object.assign(
              new Error(`Cannot remove payment in status "${row.status}".`),
              { statusCode: 409 }
            );
          }

          const paymentMonth = String(row.payment_date || '').slice(0, 7);
          if (row.currency_code === 'AED' && /^\d{4}-\d{2}$/.test(paymentMonth)) {
            const [confirmedSettlement] = await tx
              .select({ id: monthlyUaeSettlements.id, bankReference: monthlyUaeSettlements.bankReference })
              .from(monthlyUaeSettlements)
              .where(
                and(
                  eq(monthlyUaeSettlements.settlementMonth, `${paymentMonth}-01`),
                  eq(monthlyUaeSettlements.status, 'confirmed')
                )
              )
              .limit(1);
            if (confirmedSettlement) {
              throw Object.assign(
                new Error(
                  `AED payment is part of confirmed UAE settlement ${paymentMonth} (${confirmedSettlement.bankReference}). Reverse the settlement first.`
                ),
                { statusCode: 409 }
              );
            }
          }

          const origTxnId = String(row.fund_transaction_id);
          const lockedTxns = await tx.execute(
            sql`SELECT * FROM fund_transactions WHERE id = ${origTxnId} FOR UPDATE`
          );
          const origTxn = lockedTxns.rows[0] as Record<string, any> | undefined;
          if (!origTxn) {
            throw Object.assign(new Error('Linked ledger transaction not found.'), { statusCode: 404 });
          }
          if (origTxn.status === 'reversed') {
            throw Object.assign(new Error('Linked ledger transaction is already reversed.'), {
              statusCode: 409,
            });
          }

          const assetCode =
            row.currency_code === 'AED' ? '1030' : row.payment_method === 'cash' ? '1020' : '1010';
          const balances = await getAccountBalances(tx);
          const assetAcc = balances.find((a) => a.accountCode === assetCode);
          const reversalMinor = toMinorUnits(row.amount);
          if (!assetAcc || toMinorUnits(assetAcc.balance) < reversalMinor) {
            throw Object.assign(
              new Error(
                `Insufficient balance in ${assetAcc?.accountName || assetCode} (${assetAcc?.balance ?? '0.00'}) to reverse this duplicate payment.`
              ),
              { statusCode: 409 }
            );
          }

          const origLines = await tx
            .select({
              accountCode: fundAccounts.accountCode,
              side: ledgerEntries.side,
              transactionAmount: ledgerEntries.transactionAmount,
              functionalAmountInr: ledgerEntries.functionalAmountInr,
              exchangeRateToInr: ledgerEntries.exchangeRateToInr,
            })
            .from(ledgerEntries)
            .innerJoin(fundAccounts, eq(ledgerEntries.fundAccountId, fundAccounts.id))
            .where(eq(ledgerEntries.fundTransactionId, origTxnId));

          const reversedLines = origLines.map((l) => ({
            accountCode: l.accountCode,
            side: (l.side === 'debit' ? 'credit' : 'debit') as 'debit' | 'credit',
            transactionAmountMinor: toMinorUnits(l.transactionAmount),
            functionalAmountInrMinor: toMinorUnits(l.functionalAmountInr),
            exchangeRateToInr: Number(l.exchangeRateToInr),
            description: `Duplicate removal reversal of ${origTxn.transaction_number}: ${reason}`,
          }));

          const reversal = await postBalancedTransaction(tx, {
            transactionType: 'reversal',
            transactionDate: new Date().toISOString().slice(0, 10),
            referenceType: 'reversal',
            referenceId: origTxnId,
            description: `Duplicate contribution reversed (${origTxn.transaction_number}) · ${reason}`,
            idempotencyKey: `reverse-dup-pay-${submissionId}`,
            postedByUserId: auth.userAccountId,
            reversalOfTransactionId: origTxnId,
            lines: reversedLines,
          });

          await tx
            .update(fundTransactions)
            .set({ status: 'reversed' })
            .where(eq(fundTransactions.id, origTxnId));

          await tx
            .update(paymentSubmissions)
            .set({
              status: 'cancelled',
              rejectionReason: `Duplicate removed: ${reason}`,
              updatedAt: new Date(),
              updatedBy: auth.userAccountId,
            })
            .where(eq(paymentSubmissions.id, submissionId));

          if (row.contribution_due_id) {
            const [due] = await tx
              .select()
              .from(contributionDues)
              .where(eq(contributionDues.id, row.contribution_due_id))
              .limit(1);
            if (due) {
              const paidRows = await tx
                .select({ total: sql<string>`COALESCE(SUM(${paymentSubmissions.amount}), 0)` })
                .from(paymentSubmissions)
                .where(
                  and(
                    eq(paymentSubmissions.contributionDueId, due.id),
                    eq(paymentSubmissions.status, 'approved')
                  )
                );
              const totalPaidMinor = toMinorUnits(paidRows[0]?.total ?? 0);
              const dueMinor = toMinorUnits(due.dueAmount);
              const nextDueStatus =
                totalPaidMinor >= dueMinor
                  ? 'paid'
                  : totalPaidMinor > 0
                    ? 'partially_paid'
                    : 'unpaid';
              await tx
                .update(contributionDues)
                .set({ status: nextDueStatus, updatedAt: new Date() })
                .where(eq(contributionDues.id, due.id));
            }
          }

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'payment_submission',
            entityId: submissionId,
            fundTransactionId: reversal.transactionId,
            action: 'payment_duplicate_reversed',
            oldValues: {
              status: 'approved',
              fundTransactionId: origTxnId,
              amount: row.amount,
              currencyCode: row.currency_code,
              transactionReference: row.transaction_reference,
            },
            newValues: {
              status: 'cancelled',
              reversalTransactionNumber: reversal.transactionNumber,
            },
            reason,
          });

          return {
            mode: 'reversed',
            status: 'cancelled',
            reversalTransactionNumber: reversal.transactionNumber,
          };
        });

        return res.json(result);
      } catch (error: any) {
        const code = error.statusCode || 500;
        if (code === 500) console.error('Duplicate payment removal failed:', error);
        return res
          .status(code)
          .json({ error: error.message || 'Failed to remove duplicate payment.' });
      }
    }
  );

  // ============================================================================
  // 6. PRIVATE ACCESS-CONTROLLED ATTACHMENTS
  // ============================================================================
  router.get('/attachments/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const auth = req.auth!;
      const attId = String(req.params.id || '').trim();
      if (!isValidUuid(attId)) {
        return res.status(400).json({ error: 'Invalid attachment ID.' });
      }
      const isPrivileged = auth.roles.some((r) =>
        ['super_admin', 'admin', 'committee_member', 'treasurer', 'auditor'].includes(r)
      );
      const canViewTreasury = auth.roles.some((r) =>
        ['super_admin', 'admin', 'treasurer', 'auditor'].includes(r)
      );
      const [att] = await db.select().from(attachments).where(eq(attachments.id, attId)).limit(1);
      if (!att) {
        if (!isPrivileged) {
          return res.status(403).json({ error: 'Forbidden: Not authorized to view this file.' });
        }
        return res.status(404).json({ error: 'Attachment not found.' });
      }

      let isAuthorized = false;
      if (att.entityType === 'settlement') {
        isAuthorized = canViewTreasury || att.uploadedByUserId === auth.userAccountId;
      } else {
        isAuthorized = isPrivileged || att.uploadedByUserId === auth.userAccountId;
      }

      if (!isAuthorized && att.entityType === 'payment_submission') {
        const [linkedPay] = await db
          .select({
            memberId: paymentSubmissions.memberId,
            submittedByUserId: paymentSubmissions.submittedByUserId,
          })
          .from(paymentSubmissions)
          .where(eq(paymentSubmissions.id, att.entityId))
          .limit(1);
        if (
          linkedPay &&
          ((auth.memberId && linkedPay.memberId === auth.memberId) ||
            linkedPay.submittedByUserId === auth.userAccountId)
        ) {
          isAuthorized = true;
        }
      } else if (
        !isAuthorized &&
        (att.entityType === 'assistance_request' || att.entityType === 'assistance_payout')
      ) {
        const [linkedReq] = await db
          .select({ requestedByUserId: assistanceRequests.requestedByUserId })
          .from(assistanceRequests)
          .where(eq(assistanceRequests.id, att.entityId))
          .limit(1);
        if (linkedReq && linkedReq.requestedByUserId === auth.userAccountId) {
          isAuthorized = true;
        }
      } else if (!isAuthorized && att.entityType === 'assistance_approval') {
        const [linkedVote] = await db
          .select({ requestedByUserId: assistanceRequests.requestedByUserId })
          .from(assistanceApprovals)
          .innerJoin(approvalRounds, eq(assistanceApprovals.approvalRoundId, approvalRounds.id))
          .innerJoin(
            assistanceRequests,
            eq(approvalRounds.assistanceRequestId, assistanceRequests.id)
          )
          .where(eq(assistanceApprovals.id, att.entityId))
          .limit(1);
        if (linkedVote && linkedVote.requestedByUserId === auth.userAccountId) {
          isAuthorized = true;
        }
      }

      if (!isAuthorized) {
        return res.status(403).json({ error: 'Forbidden: Not authorized to view this file.' });
      }

      let buf: Buffer;
      if (att.storageObjectKey && isGcsEnabled()) {
        try {
          buf = await downloadBufferFromGcs(att.storageObjectKey);
        } catch (gcsErr) {
          console.error('Failed to download object from GCS:', gcsErr);
          if (att.fileDataBase64) {
            buf = Buffer.from(att.fileDataBase64, 'base64');
          } else {
            return res.status(404).json({ error: 'Attachment file not found in storage.' });
          }
        }
      } else if (att.fileDataBase64) {
        buf = Buffer.from(att.fileDataBase64, 'base64');
      } else {
        return res.status(404).json({ error: 'Attachment file not found.' });
      }

      const detectedMime = detectBinaryMimeType(buf);
      const safeMime =
        detectedMime &&
        (ALLOWED_ATTACHMENT_MIME_TYPES.has(detectedMime) || ALLOWED_VOICE_MIME_TYPES.has(detectedMime))
          ? detectedMime
          : att.mimeType || 'application/octet-stream';
      const safeName = sanitizeUploadFileName(att.fileName);
      const disposition =
        safeMime.startsWith('image/') || safeMime.startsWith('audio/') ? 'inline' : 'attachment';

      res.setHeader('Content-Type', safeMime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Disposition', `${disposition}; filename="${safeName}"`);
      return res.send(buf);
    } catch (error) {
      console.error('Attachment download error:', error);
      return res.status(500).json({ error: 'Failed to retrieve attachment.' });
    }
  });

  router.delete('/attachments/:id/voice', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const auth = req.auth!;
      const attId = String(req.params.id || '').trim();
      if (!isValidUuid(attId)) {
        return res.status(400).json({ error: 'Invalid attachment ID.' });
      }
      const isPrivileged = auth.roles.some((r) =>
        ['super_admin', 'admin', 'committee_member', 'treasurer', 'auditor'].includes(r)
      );

      const deleted = await db.transaction(async (tx) => {
        const [att] = await tx
          .select()
          .from(attachments)
          .where(eq(attachments.id, attId))
          .limit(1);

        if (!att) {
          throw Object.assign(
            new Error(
              isPrivileged
                ? 'Voice recording not found.'
                : 'Forbidden: Not authorized to delete this voice recording.'
            ),
            { statusCode: isPrivileged ? 404 : 403 }
          );
        }

        if (
          !att.mimeType.startsWith('audio/') ||
          (att.entityType !== 'assistance_request' && att.entityType !== 'assistance_approval')
        ) {
          throw Object.assign(new Error('Only assistance voice recordings can be deleted.'), {
            statusCode: 400,
          });
        }

        if (att.entityType === 'assistance_approval' && auth.authMethod !== 'sso') {
          throw Object.assign(
            new Error(
              'Forbidden: Deleting committee vote voice recordings requires signing in with Google SSO.'
            ),
            { statusCode: 403, code: 'SSO_REQUIRED' }
          );
        }

        if (!att.uploadedByUserId || att.uploadedByUserId !== auth.userAccountId) {
          throw Object.assign(
            new Error('Forbidden: Only the user who added this voice recording can delete it.'),
            { statusCode: 403 }
          );
        }

        let parentStatus: string | null = null;
        if (att.entityType === 'assistance_request') {
          const [reqRow] = await tx
            .select({ status: assistanceRequests.status })
            .from(assistanceRequests)
            .where(eq(assistanceRequests.id, att.entityId))
            .limit(1);
          parentStatus = reqRow?.status || null;
        } else if (att.entityType === 'assistance_approval') {
          const [voteReq] = await tx
            .select({ status: assistanceRequests.status })
            .from(assistanceApprovals)
            .innerJoin(approvalRounds, eq(assistanceApprovals.approvalRoundId, approvalRounds.id))
            .innerJoin(
              assistanceRequests,
              eq(approvalRounds.assistanceRequestId, assistanceRequests.id)
            )
            .where(eq(assistanceApprovals.id, att.entityId))
            .limit(1);
          parentStatus = voteReq?.status || null;
        }

        if (parentStatus === 'paid' || parentStatus === 'cancelled') {
          throw Object.assign(
            new Error('Cannot delete voice recordings after payout or cancellation.'),
            { statusCode: 409 }
          );
        }

        if (att.entityType === 'assistance_approval') {
          await tx
            .update(assistanceApprovals)
            .set({ voiceAttachmentId: null })
            .where(eq(assistanceApprovals.voiceAttachmentId, att.id));
        }

        const [removed] = await tx
          .delete(attachments)
          .where(eq(attachments.id, att.id))
          .returning({
            id: attachments.id,
            storageObjectKey: attachments.storageObjectKey,
            fileName: attachments.fileName,
          });

        await recordAudit(tx, {
          actorUserId: auth.userAccountId,
          actorMemberId: auth.memberId,
          actorUsername: auth.username,
          actorRoleCodes: auth.roles,
          entityType: att.entityType,
          entityId: att.entityId,
          action: 'assistance_voice_deleted',
          oldValues: {
            attachmentId: att.id,
            fileName: att.fileName,
          },
        });

        return removed;
      });

      if (deleted?.storageObjectKey) {
        void deleteObjectFromGcs(deleted.storageObjectKey);
      }

      return res.json({ ok: true, deletedId: deleted?.id || attId });
    } catch (error: any) {
      const code = Number(error?.statusCode) || 500;
      if (code === 500) {
        console.error('Delete voice recording error:', error);
        return res.status(500).json({ error: 'Failed to delete voice recording.' });
      }
      const payload: Record<string, unknown> = {
        error: error.message || 'Failed to delete voice recording.',
      };
      if (error?.code) {
        payload.code = error.code;
      }
      return res.status(code).json(payload);
    }
  });

  // ============================================================================
  // 7. ASSISTANCE REASONS (ADMIN MANAGEMENT) & ASSISTANCE REQUESTS
  // ============================================================================
  router.get(
    '/assistance-reasons',
    requireAuth,
    requireRole('admin'),
    async (_req: AuthedRequest, res) => {
      try {
        await ensureReferenceData();
        const rows = await db
          .select()
          .from(assistanceReasons)
          .orderBy(asc(assistanceReasons.status), asc(assistanceReasons.nameEn));
        return res.json({ reasons: rows });
      } catch (error) {
        console.error('Fetch admin assistance reasons error:', error);
        return res.status(500).json({ error: 'Failed to load assistance reasons.' });
      }
    }
  );

  router.post(
    '/assistance-reasons',
    requireAuth,
    requireRole('admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const nameEn = String(req.body?.nameEn || '').trim();
        const nameTa = String(req.body?.nameTa || '').trim();
        const status = req.body?.status === 'inactive' ? 'inactive' : 'active';

        if (!nameEn || !nameTa) {
          return res.status(400).json({
            error: 'Both English (EN) and Tamil (TA) reason names are required.',
          });
        }

        const existing = await db
          .select({ id: assistanceReasons.id })
          .from(assistanceReasons)
          .where(sql`LOWER(${assistanceReasons.nameEn}) = LOWER(${nameEn})`)
          .limit(1);
        if (existing.length > 0) {
          return res.status(409).json({ error: 'An assistance reason with this English name already exists.' });
        }

        const created = await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(assistanceReasons)
            .values({
              nameEn,
              nameTa,
              status,
              createdBy: auth.userAccountId,
              updatedBy: auth.userAccountId,
            })
            .returning();

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'assistance_reason',
            entityId: row.id,
            action: 'assistance_reason_created',
            newValues: { nameEn, nameTa, status },
          });

          return row;
        });

        return res.status(201).json({ reason: created });
      } catch (error: any) {
        console.error('Create assistance reason error:', error);
        return res.status(400).json({ error: error.message || 'Failed to create assistance reason.' });
      }
    }
  );

  router.patch(
    '/assistance-reasons/:id',
    requireAuth,
    requireRole('admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const id = String(req.params.id || '').trim();
        if (!isValidUuid(id)) {
          return res.status(400).json({ error: 'Invalid reason ID.' });
        }

        const [existing] = await db
          .select()
          .from(assistanceReasons)
          .where(eq(assistanceReasons.id, id))
          .limit(1);
        if (!existing) {
          return res.status(404).json({ error: 'Assistance reason not found.' });
        }

        const nameEn =
          req.body?.nameEn !== undefined ? String(req.body.nameEn).trim() : existing.nameEn;
        const nameTa =
          req.body?.nameTa !== undefined ? String(req.body.nameTa).trim() : existing.nameTa;
        const status =
          req.body?.status === 'active' || req.body?.status === 'inactive'
            ? req.body.status
            : existing.status;

        if (!nameEn || !nameTa) {
          return res.status(400).json({
            error: 'Both English (EN) and Tamil (TA) reason names are required.',
          });
        }

        const duplicate = await db
          .select({ id: assistanceReasons.id })
          .from(assistanceReasons)
          .where(sql`LOWER(${assistanceReasons.nameEn}) = LOWER(${nameEn}) AND ${assistanceReasons.id} <> ${id}`)
          .limit(1);
        if (duplicate.length > 0) {
          return res.status(409).json({ error: 'Another assistance reason with this English name already exists.' });
        }

        const updated = await db.transaction(async (tx) => {
          const [row] = await tx
            .update(assistanceReasons)
            .set({
              nameEn,
              nameTa,
              status,
              updatedAt: new Date(),
              updatedBy: auth.userAccountId,
            })
            .where(eq(assistanceReasons.id, id))
            .returning();

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'assistance_reason',
            entityId: row.id,
            action: 'assistance_reason_updated',
            oldValues: {
              nameEn: existing.nameEn,
              nameTa: existing.nameTa,
              status: existing.status,
            },
            newValues: { nameEn, nameTa, status },
          });

          return row;
        });

        return res.json({ reason: updated });
      } catch (error: any) {
        console.error('Update assistance reason error:', error);
        return res.status(400).json({ error: error.message || 'Failed to update assistance reason.' });
      }
    }
  );

  router.delete(
    '/assistance-reasons/:id',
    requireAuth,
    requireRole('admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const id = String(req.params.id || '').trim();
        if (!isValidUuid(id)) {
          return res.status(400).json({ error: 'Invalid reason ID.' });
        }

        const [existing] = await db
          .select()
          .from(assistanceReasons)
          .where(eq(assistanceReasons.id, id))
          .limit(1);
        if (!existing) {
          return res.status(404).json({ error: 'Assistance reason not found.' });
        }

        const [used] = await db
          .select({ count: sql<number>`COUNT(*)::int` })
          .from(assistanceRequests)
          .where(eq(assistanceRequests.reasonId, id));

        if ((used?.count ?? 0) > 0) {
          return res.status(409).json({
            error: 'Reason is linked to existing assistance requests. Mark it Inactive instead.',
          });
        }

        await db.transaction(async (tx) => {
          await tx.delete(assistanceReasons).where(eq(assistanceReasons.id, id));
          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'assistance_reason',
            entityId: id,
            action: 'assistance_reason_deleted',
            oldValues: {
              nameEn: existing.nameEn,
              nameTa: existing.nameTa,
              status: existing.status,
            },
          });
        });

        return res.json({ ok: true });
      } catch (error: any) {
        console.error('Delete assistance reason error:', error);
        return res.status(500).json({ error: 'Failed to delete assistance reason.' });
      }
    }
  );

  router.get('/assistance', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const auth = req.auth!;
      const isPrivileged = auth.roles.some((r) =>
        ['super_admin', 'admin', 'committee_member', 'treasurer', 'auditor'].includes(r)
      );

      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
      const statusFilter =
        typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : '';
      const requestTypeFilter =
        typeof req.query.requestType === 'string' ? req.query.requestType.trim().toLowerCase() : '';
      const rawPageSize =
        typeof req.query.pageSize === 'string' ? req.query.pageSize.trim().toLowerCase() : '';
      const page = Math.max(Number(req.query.page || 1) || 1, 1);

      let effectiveLimit = 200;
      if (rawPageSize === '5') effectiveLimit = 5;
      else if (rawPageSize === '10') effectiveLimit = 10;
      else if (rawPageSize === 'all') effectiveLimit = 500;
      const offset = rawPageSize === 'all' || !rawPageSize ? 0 : (page - 1) * effectiveLimit;

      const conditions = [];
      if (!isPrivileged) {
        conditions.push(eq(assistanceRequests.requestedByUserId, auth.userAccountId));
      }
      if (statusFilter) {
        if (statusFilter === 'pending') {
          conditions.push(inArray(assistanceRequests.status, ['pending_approval', 'submitted']));
        } else if (
          ['pending_approval', 'submitted', 'approved', 'paid', 'rejected', 'cancelled'].includes(
            statusFilter
          )
        ) {
          conditions.push(eq(assistanceRequests.status, statusFilter));
        }
      }
      if (requestTypeFilter === 'normal' || requestTypeFilter === 'emergency') {
        conditions.push(eq(assistanceRequests.requestType, requestTypeFilter));
      }
      if (q) {
        const pattern = `%${q}%`;
        conditions.push(
          sql`(
            ${assistanceRequests.requestNumber} ILIKE ${pattern}
            OR ${assistanceRequests.beneficiaryNameEn} ILIKE ${pattern}
            OR COALESCE(${assistanceRequests.beneficiaryNameTa}, '') ILIKE ${pattern}
            OR COALESCE(${assistanceRequests.familyNameEn}, '') ILIKE ${pattern}
            OR COALESCE(${assistanceRequests.streetEn}, '') ILIKE ${pattern}
            OR COALESCE(${assistanceRequests.publicRequesterName}, '') ILIKE ${pattern}
            OR COALESCE(${assistanceRequests.publicRequesterPhone}, '') ILIKE ${pattern}
            OR ${assistanceRequests.reason} ILIKE ${pattern}
            OR COALESCE(${assistanceRequests.payoutReference}, '') ILIKE ${pattern}
            OR ${assistanceRequests.status} ILIKE ${pattern}
            OR ${assistanceRequests.requestType} ILIKE ${pattern}
            OR ${assistanceRequests.requestedAmount}::text ILIKE ${pattern}
          )`
        );
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const [countRow] = await db
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(assistanceRequests)
        .where(whereClause);
      const totalCount = countRow?.count ?? 0;

      const priorityRankExpr = sql<number>`CASE
        WHEN ${assistanceRequests.status} IN ('pending_approval', 'submitted') THEN 0
        WHEN ${assistanceRequests.status} = 'approved' THEN 1
        ELSE 2
      END`;

      const requests = await db
        .select()
        .from(assistanceRequests)
        .where(whereClause)
        .orderBy(asc(priorityRankExpr), desc(assistanceRequests.createdAt))
        .limit(effectiveLimit)
        .offset(offset);

      const reasonIds = Array.from(
        new Set(requests.map((r) => r.reasonId).filter((id): id is string => Boolean(id)))
      );
      const reasonRows =
        reasonIds.length > 0
          ? await db
              .select({
                id: assistanceReasons.id,
                nameEn: assistanceReasons.nameEn,
                nameTa: assistanceReasons.nameTa,
              })
              .from(assistanceReasons)
              .where(inArray(assistanceReasons.id, reasonIds))
          : [];
      const reasonById = new Map(reasonRows.map((r) => [r.id, r]));

      const reqIds = requests.map((r) => r.id);
      const rounds =
        reqIds.length > 0
          ? await db
              .select()
              .from(approvalRounds)
              .where(inArray(approvalRounds.assistanceRequestId, reqIds))
          : [];
      const roundIds = rounds.map((r) => r.id);

      const rawVotes =
        roundIds.length > 0
          ? await db
              .select({
                id: assistanceApprovals.id,
                approvalRoundId: assistanceApprovals.approvalRoundId,
                committeeMemberId: assistanceApprovals.committeeMemberId,
                memberNameEn: members.fullNameEn,
                memberNameTa: members.fullNameTa,
                memberAvatarUrl: userAccounts.avatarDataUrl,
                decision: assistanceApprovals.decision,
                comments: assistanceApprovals.comments,
                voiceAttachmentId: assistanceApprovals.voiceAttachmentId,
                decidedAt: assistanceApprovals.decidedAt,
              })
              .from(assistanceApprovals)
              .innerJoin(members, eq(assistanceApprovals.committeeMemberId, members.id))
              .leftJoin(userAccounts, eq(userAccounts.memberId, members.id))
              .where(inArray(assistanceApprovals.approvalRoundId, roundIds))
              .orderBy(asc(assistanceApprovals.decidedAt))
          : [];

      const voiceAttIds = Array.from(
        new Set(
          rawVotes.map((v) => v.voiceAttachmentId).filter((id): id is string => Boolean(id))
        )
      );
      const voiceAttRows =
        voiceAttIds.length > 0
          ? await db
              .select({
                id: attachments.id,
                fileName: attachments.fileName,
                mimeType: attachments.mimeType,
                uploadedByUserId: attachments.uploadedByUserId,
              })
              .from(attachments)
              .where(inArray(attachments.id, voiceAttIds))
          : [];
      const voiceAttMap = new Map(voiceAttRows.map((a) => [a.id, a]));
      const votes = rawVotes.map((v) => {
        const meta = v.voiceAttachmentId ? voiceAttMap.get(v.voiceAttachmentId) : undefined;
        return {
          ...v,
          voiceFileName: meta?.fileName || null,
          voiceMimeType: meta?.mimeType || null,
          canDeleteVoice: Boolean(
            meta?.uploadedByUserId && meta.uploadedByUserId === auth.userAccountId
          ),
        };
      });

      const eligible =
        roundIds.length > 0
          ? await db
              .select()
              .from(approvalEligibleMembers)
              .where(inArray(approvalEligibleMembers.approvalRoundId, roundIds))
          : [];

      const attList =
        reqIds.length > 0
          ? await db
              .select({
                id: attachments.id,
                entityType: attachments.entityType,
                entityId: attachments.entityId,
                fileName: attachments.fileName,
                mimeType: attachments.mimeType,
                sizeBytes: attachments.sizeBytes,
                uploadedByUserId: attachments.uploadedByUserId,
              })
              .from(attachments)
              .where(
                and(
                  inArray(attachments.entityType, ['assistance_request', 'assistance_payout']),
                  inArray(attachments.entityId, reqIds)
                )
              )
          : [];

      const roundByReq = new Map(rounds.map((r) => [r.assistanceRequestId, r]));
      const votesByRound = new Map<string, typeof votes>();
      for (const v of votes) {
        const list = votesByRound.get(v.approvalRoundId) || [];
        list.push(v);
        votesByRound.set(v.approvalRoundId, list);
      }
      const eligibleByRound = new Map<string, Set<string>>();
      for (const e of eligible) {
        const set = eligibleByRound.get(e.approvalRoundId) || new Set<string>();
        set.add(e.committeeMemberId);
        eligibleByRound.set(e.approvalRoundId, set);
      }
      const attMap = new Map<
        string,
        Array<{
          id: string;
          entityType: string;
          fileName: string;
          mimeType: string;
          sizeBytes: number;
          canDelete: boolean;
        }>
      >();
      for (const a of attList) {
        const list = attMap.get(a.entityId) || [];
        list.push({
          id: a.id,
          entityType: a.entityType,
          fileName: a.fileName,
          mimeType: a.mimeType,
          sizeBytes: a.sizeBytes,
          canDelete: Boolean(
            a.mimeType.startsWith('audio/') &&
              a.uploadedByUserId &&
              a.uploadedByUserId === auth.userAccountId
          ),
        });
        attMap.set(a.entityId, list);
      }

      const enriched = requests.map((reqRow) => {
        const round = roundByReq.get(reqRow.id);
        const roundVotes = round ? votesByRound.get(round.id) || [] : [];
        const eligibleSet = round ? eligibleByRound.get(round.id) : undefined;
        const approvalsCount = roundVotes.filter((v) => v.decision === 'approved').length;
        const rejectionsCount = roundVotes.filter((v) => v.decision === 'rejected').length;
        const myVote = auth.memberId
          ? roundVotes.find((v) => v.committeeMemberId === auth.memberId) || null
          : null;
        const isEligibleVoter = Boolean(
          auth.authMethod === 'sso' &&
            auth.memberId &&
            eligibleSet?.has(auth.memberId) &&
            auth.roles.includes('committee_member')
        );

        const reasonMeta = reqRow.reasonId ? reasonById.get(reqRow.reasonId) : undefined;
        const { publicTrackingTokenHash: _omitTrackingHash, ...safeReqRow } = reqRow;
        return {
          ...safeReqRow,
          reasonNameEn: reasonMeta?.nameEn || null,
          reasonNameTa: reasonMeta?.nameTa || null,
          round: round
            ? {
                ...round,
                approvalsCount,
                rejectionsCount,
                votes: roundVotes,
                isEligibleVoter,
                hasVoted: Boolean(myVote),
                myVote,
              }
            : null,
          attachments: attMap.get(reqRow.id) || [],
        };
      });

      const totalPages =
        rawPageSize === 'all' || !rawPageSize
          ? 1
          : Math.max(1, Math.ceil(totalCount / effectiveLimit));

      return res.json({
        requests: enriched,
        totalCount,
        page,
        pageSize: rawPageSize === 'all' || !rawPageSize ? 'all' : effectiveLimit,
        totalPages,
      });
    } catch (error) {
      console.error('Fetch assistance requests failed:', error);
      return res.status(500).json({ error: 'Failed to load assistance requests.' });
    }
  });

  router.post('/assistance', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const auth = req.auth!;
      if (!(await checkDistributedRateLimit(`asst-submit:${auth.userAccountId}`, 20, 15 * 60_000))) {
        return res.status(429).json({ error: 'Too many assistance requests. Please wait and retry.' });
      }
      const body = req.body || {};
      const isAdminOrCommittee = auth.roles.some(
        (r) => r === 'super_admin' || r === 'admin' || r === 'committee_member'
      );
      const beneficiaryNameEn = String(body.beneficiaryName ?? body.beneficiaryNameEn ?? '').trim();
      const rawReasonId = typeof body.reasonId === 'string' ? body.reasonId.trim() : '';
      const rawReasonText = String(body.reason || '').trim();
      const requestType =
        isAdminOrCommittee && body.requestType === 'emergency' ? 'emergency' : 'normal';
      const currencyCode = isValidCurrency(body.currencyCode) ? body.currencyCode : 'INR';
      const amountNum = Number(body.requestedAmount);

      let resolvedReasonId: string | null = null;
      let resolvedReasonText = rawReasonText;
      if (rawReasonId) {
        if (!isValidUuid(rawReasonId)) {
          return res.status(400).json({ error: 'Selected reason is invalid.' });
        }
        const [reasonRow] = await db
          .select()
          .from(assistanceReasons)
          .where(and(eq(assistanceReasons.id, rawReasonId), eq(assistanceReasons.status, 'active')))
          .limit(1);
        if (!reasonRow) {
          return res.status(400).json({ error: 'Selected assistance reason is inactive or not found.' });
        }
        resolvedReasonId = reasonRow.id;
        resolvedReasonText = rawReasonText
          ? `${reasonRow.nameEn} — ${rawReasonText}`
          : reasonRow.nameEn;
      }

      if (!beneficiaryNameEn || !resolvedReasonText || !Number.isFinite(amountNum) || amountNum <= 0) {
        return res.status(400).json({
          error: 'Beneficiary name, positive amount, and reason are required.',
        });
      }

      let attachmentData: ReturnType<typeof validateAttachmentPayload> = null;
      if (body.attachment) {
        attachmentData = validateAttachmentPayload(body.attachment);
      }

      let voiceAttachmentData: ReturnType<typeof validateVoiceAttachmentPayload> = null;
      if (body.voiceAttachment) {
        if (!isAdminOrCommittee) {
          return res.status(403).json({
            error: 'Only administrators or committee members can attach voice explanations to assistance requests.',
          });
        }
        try {
          voiceAttachmentData = validateVoiceAttachmentPayload(body.voiceAttachment);
        } catch (voiceErr: any) {
          return res.status(400).json({ error: voiceErr?.message || 'Invalid voice recording.' });
        }
      }

      const uploadedGcsKeys: string[] = [];
      let created;
      try {
        created = await db.transaction(async (tx) => {
          const requestNumber = await generateNextAssistanceRequestNumber(tx);
        const committeeRole = await tx
          .select()
          .from(roles)
          .where(eq(roles.code, 'committee_member'))
          .limit(1);

        const eligibleRows = committeeRole.length
          ? await tx
              .select({ memberId: memberRoles.memberId })
              .from(memberRoles)
              .innerJoin(members, eq(memberRoles.memberId, members.id))
              .where(and(eq(memberRoles.roleId, committeeRole[0].id), eq(members.status, 'active')))
          : [];

        const initialStatus = eligibleRows.length > 0 ? 'pending_approval' : 'submitted';

        const [row] = await tx
          .insert(assistanceRequests)
          .values({
            requestNumber,
            requestedByUserId: auth.userAccountId,
              beneficiaryNameEn,
              beneficiaryNameTa: null,
              familyNameEn: String(body.familyNameEn || '').trim() || null,
            familyNameTa: String(body.familyNameTa || '').trim() || null,
            streetEn: String(body.streetEn || '').trim() || null,
            streetTa: String(body.streetTa || '').trim() || null,
            requestedAmount: amountNum.toFixed(2),
            currencyCode,
            reasonId: resolvedReasonId,
            reason: resolvedReasonText,
            requestType,
            status: initialStatus,
            createdBy: auth.userAccountId,
            updatedBy: auth.userAccountId,
          })
          .returning();

        if (eligibleRows.length > 0) {
          const requiredApprovals =
            requestType === 'emergency' ? 1 : Math.ceil(eligibleRows.length * 0.5);
          const [round] = await tx
            .insert(approvalRounds)
            .values({
              assistanceRequestId: row.id,
              eligibleCommitteeCount: eligibleRows.length,
              requiredApprovals,
              approvalType: requestType,
            })
            .returning();

          for (const e of eligibleRows) {
            await tx.insert(approvalEligibleMembers).values({
              approvalRoundId: round.id,
              committeeMemberId: e.memberId,
            });
          }
        }

        if (attachmentData) {
          await insertAttachmentRecord(tx, {
            entityType: 'assistance_request',
            entityId: row.id,
            ...attachmentData,
            uploadedByUserId: auth.userAccountId,
            uploadedKeysTracker: uploadedGcsKeys,
          });
        }

        if (voiceAttachmentData) {
          await insertAttachmentRecord(tx, {
            entityType: 'assistance_request',
            entityId: row.id,
            ...voiceAttachmentData,
            uploadedByUserId: auth.userAccountId,
            uploadedKeysTracker: uploadedGcsKeys,
          });
        }

        const notifDispatch = await notifyCommitteeMembers(tx, {
          type: 'assistance_triggered',
          assistanceRequestId: row.id,
          requestNumber,
          beneficiaryNameEn,
          requestedAmount: row.requestedAmount,
          currencyCode,
          requestType,
        });

        await recordAudit(tx, {
          actorUserId: auth.userAccountId,
          actorMemberId: auth.memberId,
          actorUsername: auth.username,
          actorRoleCodes: auth.roles,
          entityType: 'assistance_request',
          entityId: row.id,
          action: 'assistance_requested',
          newValues: {
            requestNumber,
            requestType,
            requestedAmount: row.requestedAmount,
            currencyCode,
            eligibleCommitteeCount: eligibleRows.length,
            hasVoiceRecording: Boolean(voiceAttachmentData),
          },
        });

          return { row, notifDispatch };
        });
      } catch (txErr) {
        for (const key of uploadedGcsKeys) {
          void deleteObjectFromGcs(key);
        }
        throw txErr;
      }

      void sendWebPushToUsers(created.notifDispatch.recipientUserIds, {
        title: created.notifDispatch.titleEn,
        body: created.notifDispatch.messageEn,
        url: '/',
        tag: `assistance-${created.row.id}`,
        entityType: 'assistance_request',
        entityId: created.row.id,
      });

      return res.status(201).json({ request: created.row });
    } catch (error: any) {
      console.error('Create assistance request failed:', error);
      return res.status(400).json({ error: error.message || 'Failed to create assistance request.' });
    }
  });

  router.patch(
    '/assistance/:id',
    requireAuth,
    requireRole('admin', 'committee_member'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const requestId = String(req.params.id || '').trim();
        if (!isValidUuid(requestId)) {
          return res.status(400).json({ error: 'Invalid assistance request ID.' });
        }
        const body = req.body || {};

        let editVoiceData: ReturnType<typeof validateVoiceAttachmentPayload> = null;
        if (body.voiceAttachment) {
          try {
            editVoiceData = validateVoiceAttachmentPayload(body.voiceAttachment);
          } catch (voiceErr: any) {
            return res.status(400).json({ error: voiceErr?.message || 'Invalid voice recording.' });
          }
        }

        const removeVoiceIds = Array.isArray(body.removeVoiceAttachmentIds)
          ? body.removeVoiceAttachmentIds
              .map((id: unknown) => String(id || '').trim())
              .filter((id: string) => isValidUuid(id))
          : [];

        const uploadedGcsKeys: string[] = [];
        let updatedResult;
        try {
          updatedResult = await db.transaction(async (tx) => {
            const locked = await tx.execute(
            sql`SELECT * FROM assistance_requests WHERE id = ${requestId} FOR UPDATE`
          );
          const existing = locked.rows[0] as Record<string, any> | undefined;
          if (!existing) {
            throw Object.assign(new Error('Assistance request not found.'), { statusCode: 404 });
          }
          if (existing.status === 'cancelled') {
            throw Object.assign(new Error('Cancelled assistance requests cannot be edited.'), {
              statusCode: 409,
            });
          }

          const nextBeneficiaryEn =
            body.beneficiaryName !== undefined
              ? String(body.beneficiaryName).trim()
              : body.beneficiaryNameEn !== undefined
                ? String(body.beneficiaryNameEn).trim()
                : String(existing.beneficiary_name_en);
          if (!nextBeneficiaryEn) {
            throw Object.assign(new Error('Beneficiary name is required.'), {
              statusCode: 400,
            });
          }

          const nextAmountNum =
            body.requestedAmount !== undefined
              ? Number(body.requestedAmount)
              : Number(existing.requested_amount);
          const nextCurrency =
            body.currencyCode !== undefined
              ? isValidCurrency(body.currencyCode)
                ? body.currencyCode
                : null
              : (existing.currency_code as 'INR' | 'AED');
          if (!nextCurrency) {
            throw Object.assign(new Error('Invalid currency code.'), { statusCode: 400 });
          }
          if (!Number.isFinite(nextAmountNum) || nextAmountNum <= 0) {
            throw Object.assign(new Error('Requested amount must be positive.'), {
              statusCode: 400,
            });
          }

          if (
            existing.status === 'paid' &&
            (nextAmountNum.toFixed(2) !== Number(existing.requested_amount).toFixed(2) ||
              nextCurrency !== existing.currency_code)
          ) {
            throw Object.assign(
              new Error('Cannot modify requested amount or currency after payout has posted to the ledger.'),
              { statusCode: 409 }
            );
          }

          const nextType =
            body.requestType === 'emergency' || body.requestType === 'normal'
              ? body.requestType
              : (existing.request_type as 'normal' | 'emergency');

          let nextReasonId: string | null = existing.reason_id ?? null;
          let nextReasonText: string =
            body.reason !== undefined ? String(body.reason).trim() : String(existing.reason);
          if (body.reasonId !== undefined) {
            const rawReasonId = String(body.reasonId || '').trim();
            if (rawReasonId) {
              if (!isValidUuid(rawReasonId)) {
                throw Object.assign(new Error('Selected reason is invalid.'), { statusCode: 400 });
              }
              const [reasonRow] = await tx
                .select()
                .from(assistanceReasons)
                .where(eq(assistanceReasons.id, rawReasonId))
                .limit(1);
              if (!reasonRow) {
                throw Object.assign(new Error('Selected assistance reason not found.'), {
                  statusCode: 400,
                });
              }
              nextReasonId = reasonRow.id;
              const notesSuffix = body.reason !== undefined ? String(body.reason).trim() : '';
              nextReasonText = notesSuffix
                ? `${reasonRow.nameEn} — ${notesSuffix}`
                : reasonRow.nameEn;
            } else {
              nextReasonId = null;
            }
          }
          if (!nextReasonText) {
            throw Object.assign(new Error('Reason is required.'), { statusCode: 400 });
          }

          const [saved] = await tx
            .update(assistanceRequests)
            .set({
              beneficiaryNameEn: nextBeneficiaryEn,
              beneficiaryNameTa:
                body.beneficiaryName !== undefined || body.beneficiaryNameEn !== undefined
                  ? null
                  : existing.beneficiary_name_ta,
              familyNameEn:
                body.familyNameEn !== undefined
                  ? String(body.familyNameEn || '').trim() || null
                  : existing.family_name_en,
              familyNameTa:
                body.familyNameTa !== undefined
                  ? String(body.familyNameTa || '').trim() || null
                  : existing.family_name_ta,
              streetEn:
                body.streetEn !== undefined
                  ? String(body.streetEn || '').trim() || null
                  : existing.street_en,
              streetTa:
                body.streetTa !== undefined
                  ? String(body.streetTa || '').trim() || null
                  : existing.street_ta,
              publicRequesterName:
                body.publicRequesterName !== undefined
                  ? String(body.publicRequesterName || '').trim() || null
                  : existing.public_requester_name,
              publicRequesterPhone:
                body.publicRequesterPhone !== undefined
                  ? String(body.publicRequesterPhone || '').trim() || null
                  : existing.public_requester_phone,
              requestedAmount: nextAmountNum.toFixed(2),
              currencyCode: nextCurrency,
              reasonId: nextReasonId,
              reason: nextReasonText,
              requestType: nextType,
              updatedAt: new Date(),
              updatedBy: auth.userAccountId,
            })
            .where(eq(assistanceRequests.id, requestId))
            .returning();

          if (existing.status === 'pending_approval' && nextType !== existing.request_type) {
            const [round] = await tx
              .select()
              .from(approvalRounds)
              .where(eq(approvalRounds.assistanceRequestId, requestId))
              .limit(1);
            if (round && !round.closedAt) {
              const nextRequired =
                nextType === 'emergency' ? 1 : Math.ceil(round.eligibleCommitteeCount * 0.5);
              await tx
                .update(approvalRounds)
                .set({
                  approvalType: nextType,
                  requiredApprovals: nextRequired,
                })
                .where(eq(approvalRounds.id, round.id));
            }
          }

          const deletedVoiceStorageKeys: string[] = [];
          if (removeVoiceIds.length > 0 && existing.status !== 'paid') {
            const deletedVoiceRows = await tx
              .delete(attachments)
              .where(
                and(
                  eq(attachments.entityType, 'assistance_request'),
                  eq(attachments.entityId, requestId),
                  eq(attachments.uploadedByUserId, auth.userAccountId),
                  inArray(attachments.id, removeVoiceIds),
                  sql`${attachments.mimeType} LIKE 'audio/%'`
                )
              )
              .returning({ storageObjectKey: attachments.storageObjectKey });
            for (const deletedVoice of deletedVoiceRows) {
              if (deletedVoice.storageObjectKey) {
                deletedVoiceStorageKeys.push(deletedVoice.storageObjectKey);
              }
            }
          }

          if (editVoiceData) {
            await insertAttachmentRecord(tx, {
              entityType: 'assistance_request',
              entityId: requestId,
              ...editVoiceData,
              uploadedByUserId: auth.userAccountId,
              uploadedKeysTracker: uploadedGcsKeys,
            });
          }

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'assistance_request',
            entityId: requestId,
            action: 'assistance_updated',
            oldValues: {
              beneficiaryNameEn: existing.beneficiary_name_en,
              requestedAmount: existing.requested_amount,
              currencyCode: existing.currency_code,
              requestType: existing.request_type,
              reason: existing.reason,
            },
            newValues: {
              beneficiaryNameEn: saved.beneficiaryNameEn,
              requestedAmount: saved.requestedAmount,
              currencyCode: saved.currencyCode,
              requestType: saved.requestType,
              reason: saved.reason,
              addedVoiceNote: Boolean(editVoiceData),
              removedVoiceCount: existing.status !== 'paid' ? removeVoiceIds.length : 0,
            },
          });

            return { saved, deletedVoiceStorageKeys };
          });
        } catch (txErr) {
          for (const key of uploadedGcsKeys) {
            void deleteObjectFromGcs(key);
          }
          throw txErr;
        }

        for (const key of updatedResult.deletedVoiceStorageKeys) {
          void deleteObjectFromGcs(key);
        }

        return res.json({ request: updatedResult.saved });
      } catch (error: any) {
        return res
          .status(error.statusCode || 500)
          .json({ error: error.message || 'Failed to update assistance request.' });
      }
    }
  );

  router.post(
    '/assistance/:id/vote',
    requireAuth,
    requireRole('committee_member'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        if (!(await checkDistributedRateLimit(`asst-vote:${auth.userAccountId}`, 60, 15 * 60_000))) {
          return res.status(429).json({ error: 'Too many committee vote actions. Please wait and retry.' });
        }
        if (!auth.memberId) {
          return res.status(403).json({ error: 'Committee voter must be linked to a member record.' });
        }
        const requestId = String(req.params.id || '').trim();
        if (!isValidUuid(requestId)) {
          return res.status(400).json({ error: 'Invalid assistance request ID.' });
        }
        const rawDecision = req.body?.decision;
        if (rawDecision !== 'approved' && rawDecision !== 'rejected') {
          return res.status(400).json({ error: "Decision must be 'approved' or 'rejected'." });
        }
        const decision: 'approved' | 'rejected' = rawDecision;
        const comments = String(req.body?.comments || '').trim().slice(0, 1000) || null;
        const keepExistingVoice = Boolean(req.body?.keepExistingVoice);
        let voiceAttachment: ReturnType<typeof validateVoiceAttachmentPayload> = null;
        if (req.body?.voiceAttachment) {
          try {
            voiceAttachment = validateVoiceAttachmentPayload(req.body.voiceAttachment);
          } catch (voiceErr: any) {
            return res.status(400).json({ error: voiceErr?.message || 'Invalid voice recording.' });
          }
        }

        const uploadedGcsKeys: string[] = [];
        let outcome;
        try {
          outcome = await db.transaction(async (tx) => {
            const lockedReq = await tx.execute(
            sql`SELECT * FROM assistance_requests WHERE id = ${requestId} FOR UPDATE`
          );
          const reqRow = lockedReq.rows[0] as Record<string, any> | undefined;
          if (!reqRow) {
            throw Object.assign(new Error('Assistance request not found.'), { statusCode: 404 });
          }
          if (reqRow.status !== 'pending_approval') {
            throw Object.assign(
              new Error(`Voting is closed; current status is ${reqRow.status}.`),
              { statusCode: 409 }
            );
          }

          if (reqRow.requested_by_user_id === auth.userAccountId || reqRow.created_by === auth.userAccountId) {
            await recordAudit(tx, {
              actorUserId: auth.userAccountId,
              actorMemberId: auth.memberId,
              actorUsername: auth.username,
              actorRoleCodes: auth.roles,
              entityType: 'assistance_request',
              entityId: requestId,
              action: 'assistance_self_approval_blocked',
              reason: 'Separation of duties violation',
            });
            throw Object.assign(
              new Error('Separation of duties: request creator cannot vote on their own assistance request.'),
              { statusCode: 403 }
            );
          }

          const [round] = await tx
            .select()
            .from(approvalRounds)
            .where(eq(approvalRounds.assistanceRequestId, requestId))
            .limit(1);
          if (!round || round.closedAt) {
            throw Object.assign(new Error('Approval round is closed or unavailable.'), {
              statusCode: 409,
            });
          }

          const [eligible] = await tx
            .select()
            .from(approvalEligibleMembers)
            .where(
              and(
                eq(approvalEligibleMembers.approvalRoundId, round.id),
                eq(approvalEligibleMembers.committeeMemberId, auth.memberId!)
              )
            )
            .limit(1);
          if (!eligible) {
            throw Object.assign(
              new Error('You are not in the frozen eligible committee voter list for this round.'),
              { statusCode: 403 }
            );
          }

          const [existingVote] = await tx
            .select()
            .from(assistanceApprovals)
            .where(
              and(
                eq(assistanceApprovals.approvalRoundId, round.id),
                eq(assistanceApprovals.committeeMemberId, auth.memberId!)
              )
            )
            .limit(1);

          const approvalId = existingVote ? existingVote.id : crypto.randomUUID();
          let voiceAttachmentId: string | null = null;
          let replacedVoiceAttachmentId: string | null = null;

          if (voiceAttachment) {
            const insertedVoice = await insertAttachmentRecord(tx, {
              entityType: 'assistance_approval',
              entityId: approvalId,
              ...voiceAttachment,
              uploadedByUserId: auth.userAccountId,
              uploadedKeysTracker: uploadedGcsKeys,
            });
            voiceAttachmentId = insertedVoice.id;
            if (existingVote?.voiceAttachmentId) {
              replacedVoiceAttachmentId = existingVote.voiceAttachmentId;
            }
          } else if (existingVote && keepExistingVoice && existingVote.voiceAttachmentId) {
            voiceAttachmentId = existingVote.voiceAttachmentId;
          } else if (existingVote?.voiceAttachmentId) {
            replacedVoiceAttachmentId = existingVote.voiceAttachmentId;
          }

          if (decision === 'rejected' && !comments && !voiceAttachmentId) {
            throw Object.assign(
              new Error('Please provide a comment or voice recording explaining your rejection.'),
              { statusCode: 400 }
            );
          }

          const replacedVoiceStorageKeys: string[] = [];
          if (existingVote) {
            await tx
              .update(assistanceApprovals)
              .set({
                decision,
                comments,
                voiceAttachmentId,
                decidedAt: new Date(),
              })
              .where(eq(assistanceApprovals.id, existingVote.id));

            if (replacedVoiceAttachmentId) {
              const deletedOldVoice = await tx
                .delete(attachments)
                .where(eq(attachments.id, replacedVoiceAttachmentId))
                .returning({ storageObjectKey: attachments.storageObjectKey });
              for (const row of deletedOldVoice) {
                if (row.storageObjectKey) {
                  replacedVoiceStorageKeys.push(row.storageObjectKey);
                }
              }
            }
          } else {
            await tx.insert(assistanceApprovals).values({
              id: approvalId,
              approvalRoundId: round.id,
              committeeMemberId: auth.memberId!,
              decision,
              comments,
              voiceAttachmentId,
            });
          }

          const allVotes = await tx
            .select()
            .from(assistanceApprovals)
            .where(eq(assistanceApprovals.approvalRoundId, round.id));

          const approvedCount = allVotes.filter((v) => v.decision === 'approved').length;
          const rejectedCount = allVotes.filter((v) => v.decision === 'rejected').length;

          let nextStatus = 'pending_approval';
          if (approvedCount >= round.requiredApprovals) {
            nextStatus = 'approved';
          } else if (rejectedCount > round.eligibleCommitteeCount - round.requiredApprovals) {
            // Mathematically impossible to reach required approvals
            nextStatus = 'rejected';
          }

          let committeePush: NotificationDispatchResult | null = null;
          let treasurerPush: NotificationDispatchResult | null = null;

          if (nextStatus !== 'pending_approval') {
            await tx
              .update(approvalRounds)
              .set({ closedAt: new Date() })
              .where(eq(approvalRounds.id, round.id));
            await tx
              .update(assistanceRequests)
              .set({
                status: nextStatus,
                rejectionReason:
                  nextStatus === 'rejected'
                    ? comments || (voiceAttachmentId ? 'Voice note attached by committee' : 'Rejected by committee threshold')
                    : null,
                updatedAt: new Date(),
                updatedBy: auth.userAccountId,
              })
              .where(eq(assistanceRequests.id, requestId));

            committeePush = await notifyCommitteeMembers(tx, {
              type: nextStatus === 'approved' ? 'assistance_approved' : 'assistance_rejected',
              assistanceRequestId: requestId,
              requestNumber: String(reqRow.request_number),
              beneficiaryNameEn: String(reqRow.beneficiary_name_en),
              requestedAmount: String(reqRow.requested_amount),
              currencyCode: String(reqRow.currency_code),
              requestType: reqRow.request_type === 'emergency' ? 'emergency' : 'normal',
            });

            if (nextStatus === 'approved') {
              treasurerPush = await notifyTreasurers(tx, {
                type: 'assistance_payout_ready',
                assistanceRequestId: requestId,
                requestNumber: String(reqRow.request_number),
                beneficiaryNameEn: String(reqRow.beneficiary_name_en),
                amount: String(reqRow.requested_amount),
                currencyCode: String(reqRow.currency_code),
              });
            }
          }

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'assistance_request',
            entityId: requestId,
            action: existingVote ? 'assistance_vote_updated' : `assistance_vote_${decision}`,
            oldValues: existingVote
              ? {
                  decision: existingVote.decision,
                  comments: existingVote.comments,
                  hasVoiceRecording: Boolean(existingVote.voiceAttachmentId),
                }
              : undefined,
            newValues: {
              decision,
              approvedCount,
              rejectedCount,
              requiredApprovals: round.requiredApprovals,
              resultingStatus: nextStatus,
              hasVoiceRecording: Boolean(voiceAttachmentId),
            },
            reason: comments || (voiceAttachmentId ? 'Voice recording' : null),
          });

            return {
              status: nextStatus,
              approvedCount,
              rejectedCount,
              requiredApprovals: round.requiredApprovals,
              voiceAttachmentId,
              updated: Boolean(existingVote),
              committeePush,
              treasurerPush,
              replacedVoiceStorageKeys,
            };
          });
        } catch (txErr) {
          for (const key of uploadedGcsKeys) {
            void deleteObjectFromGcs(key);
          }
          throw txErr;
        }

        for (const key of outcome.replacedVoiceStorageKeys) {
          void deleteObjectFromGcs(key);
        }

        if (outcome.committeePush) {
          void sendWebPushToUsers(outcome.committeePush.recipientUserIds, {
            title: outcome.committeePush.titleEn,
            body: outcome.committeePush.messageEn,
            url: '/',
            tag: `assistance-${requestId}`,
            entityType: 'assistance_request',
            entityId: requestId,
          });
        }
        if (outcome.treasurerPush) {
          void sendWebPushToUsers(outcome.treasurerPush.recipientUserIds, {
            title: outcome.treasurerPush.titleEn,
            body: outcome.treasurerPush.messageEn,
            url: '/',
            tag: `payout-ready-${requestId}`,
            entityType: 'assistance_payout',
            entityId: requestId,
          });
        }

        return res.json({
          status: outcome.status,
          approvedCount: outcome.approvedCount,
          rejectedCount: outcome.rejectedCount,
          requiredApprovals: outcome.requiredApprovals,
          voiceAttachmentId: outcome.voiceAttachmentId,
          updated: outcome.updated,
        });
      } catch (error: any) {
        return res.status(error.statusCode || 500).json({ error: error.message || 'Vote failed.' });
      }
    }
  );

  router.post(
    '/assistance/:id/payout',
    requireAuth,
    requireRole('treasurer', 'admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        if (!(await checkDistributedRateLimit(`asst-payout:${auth.userAccountId}`, 30, 15 * 60_000))) {
          return res.status(429).json({ error: 'Too many payout requests. Please wait and retry.' });
        }
        const requestId = String(req.params.id || '').trim();
        if (!isValidUuid(requestId)) {
          return res.status(400).json({ error: 'Invalid assistance request ID.' });
        }
        const body = req.body || {};
        const isTreasurer = auth.roles.includes('treasurer');
        const overrideReason = String(body.overrideReason || '').trim();
        if (!isTreasurer && hasAdminRole(auth.roles) && !overrideReason) {
          return res.status(400).json({
            error: 'Admin payout override requires an explicit reason.',
          });
        }

        const payoutAmountNum = Number(body.payoutAmount);
        const payoutCurrency = isValidCurrency(body.currencyCode) ? body.currencyCode : 'INR';
        const accountCode = String(body.accountCode || (payoutCurrency === 'AED' ? '1030' : '1010'));
        const payoutReference = String(body.payoutReference || '').trim();
        const payoutDate = String(body.payoutDate || new Date().toISOString().slice(0, 10));
        const idempotencyKey = `asst-payout-${requestId}`;

        if (!isValidIsoDate(payoutDate)) {
          return res.status(400).json({ error: 'Payout date must be in YYYY-MM-DD format.' });
        }
        if (!Number.isFinite(payoutAmountNum) || payoutAmountNum <= 0 || !payoutReference) {
          return res.status(400).json({
            error: 'Positive payout amount and bank/cash payout reference are required.',
          });
        }

        let payoutAttachmentData: ReturnType<typeof validateAttachmentPayload> = null;
        if (!body.attachment) {
          return res.status(400).json({
            error: 'A payout receipt or supporting proof attachment (PNG, JPG, WEBP, or PDF) is required.',
          });
        }
        try {
          payoutAttachmentData = validateAttachmentPayload(body.attachment);
        } catch (attErr: any) {
          return res.status(400).json({
            error: attErr?.message || 'Invalid payout proof attachment.',
          });
        }
        if (!payoutAttachmentData) {
          return res.status(400).json({
            error: 'A payout receipt or supporting proof attachment (PNG, JPG, WEBP, or PDF) is required.',
          });
        }

        const uploadedGcsKeys: string[] = [];
        let result;
        try {
          result = await db.transaction(async (tx) => {
          const locked = await tx.execute(
            sql`SELECT * FROM assistance_requests WHERE id = ${requestId} FOR UPDATE`
          );
          const reqRow = locked.rows[0] as Record<string, any> | undefined;
          if (!reqRow) {
            throw Object.assign(new Error('Assistance request not found.'), { statusCode: 404 });
          }

          if (reqRow.status === 'paid' && reqRow.payout_transaction_id) {
            return {
              alreadyPaid: true,
              transactionId: reqRow.payout_transaction_id as string,
            };
          }

          if (reqRow.status !== 'approved') {
            throw Object.assign(
              new Error(`Payout blocked: request status is "${reqRow.status}", must be "approved".`),
              { statusCode: 409 }
            );
          }

          if (payoutCurrency !== reqRow.currency_code) {
            throw Object.assign(
              new Error(
                `Payout currency (${payoutCurrency}) must match approved request currency (${reqRow.currency_code}).`
              ),
              { statusCode: 400 }
            );
          }
          if (toMinorUnits(payoutAmountNum) !== toMinorUnits(reqRow.requested_amount)) {
            throw Object.assign(
              new Error(
                `Payout amount (${payoutAmountNum.toFixed(2)}) must match approved request amount (${Number(reqRow.requested_amount).toFixed(2)}).`
              ),
              { statusCode: 400 }
            );
          }

          const balances = await getAccountBalances(tx);
          const sourceAcc = balances.find((a) => a.accountCode === accountCode);
          if (!sourceAcc || sourceAcc.accountType !== 'asset' || sourceAcc.currencyCode !== payoutCurrency) {
            throw Object.assign(new Error('Invalid asset payout account for selected currency.'), {
              statusCode: 400,
            });
          }

          const payoutMinor = toMinorUnits(payoutAmountNum);
          const availMinor = toMinorUnits(sourceAcc.balance);
          if (availMinor < payoutMinor) {
            throw Object.assign(
              new Error(
                `Insufficient balance in ${sourceAcc.accountName}. Available: ${payoutCurrency} ${sourceAcc.balance}.`
              ),
              { statusCode: 409 }
            );
          }

          const rate = payoutCurrency === 'INR' ? 1 : DEFAULT_AED_TO_INR_REPORTING_RATE;
          const functionalInrMinor = Math.round(payoutMinor * rate);
          const expenseCode = payoutCurrency === 'AED' ? '5020' : '5010';

          const posted = await postBalancedTransaction(tx, {
            transactionType: 'assistance_payout',
            transactionDate: payoutDate,
            referenceType: 'assistance_request',
            referenceId: requestId,
            description: `Assistance payout ${reqRow.request_number} to ${reqRow.beneficiary_name_en} · Ref ${payoutReference}`,
            idempotencyKey,
            postedByUserId: auth.userAccountId,
            lines: [
              {
                accountCode: expenseCode,
                side: 'debit',
                transactionAmountMinor: payoutMinor,
                functionalAmountInrMinor: functionalInrMinor,
                exchangeRateToInr: rate,
              },
              {
                accountCode,
                side: 'credit',
                transactionAmountMinor: payoutMinor,
                functionalAmountInrMinor: functionalInrMinor,
                exchangeRateToInr: rate,
              },
            ],
          });

          const insertedPayoutAttachment = await insertAttachmentRecord(tx, {
            entityType: 'assistance_payout',
            entityId: requestId,
            ...payoutAttachmentData,
            uploadedByUserId: auth.userAccountId,
            uploadedKeysTracker: uploadedGcsKeys,
          });

          await tx
            .update(assistanceRequests)
            .set({
              status: 'paid',
              payoutAmount: payoutAmountNum.toFixed(2),
              payoutCurrencyCode: payoutCurrency,
              payoutAccountId: sourceAcc.accountId,
              payoutReference,
              payoutTransactionId: posted.transactionId,
              paidAt: new Date(),
              paidByUserId: auth.userAccountId,
              updatedAt: new Date(),
              updatedBy: auth.userAccountId,
            })
            .where(eq(assistanceRequests.id, requestId));

          const [remainingApprovedRow] = await tx
            .select({ count: sql<number>`COUNT(*)::int` })
            .from(assistanceRequests)
            .where(inArray(assistanceRequests.status, ['approved', 'ready_for_payout']));

          let allPaidPush: NotificationDispatchResult | null = null;
          if ((remainingApprovedRow?.count ?? 0) === 0) {
            allPaidPush = await notifyTreasurers(tx, {
              type: 'all_payouts_completed',
              assistanceRequestId: requestId,
              requestNumber: String(reqRow.request_number),
              beneficiaryNameEn: String(reqRow.beneficiary_name_en),
              amount: payoutAmountNum.toFixed(2),
              currencyCode: payoutCurrency,
            });
          }

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'assistance_request',
            entityId: requestId,
            fundTransactionId: posted.transactionId,
            action: 'assistance_payout_executed',
            oldValues: { status: 'approved' },
            newValues: {
              status: 'paid',
              payoutAmount: payoutAmountNum.toFixed(2),
              payoutCurrency,
              payoutReference,
              payoutAttachmentId: insertedPayoutAttachment.id,
              transactionNumber: posted.transactionNumber,
              remainingApprovedCount: remainingApprovedRow?.count ?? 0,
            },
            reason: overrideReason || null,
          });

            return {
              alreadyPaid: false,
              transactionId: posted.transactionId,
              transactionNumber: posted.transactionNumber,
              allPaidPush,
            };
          });
        } catch (txErr) {
          for (const key of uploadedGcsKeys) {
            void deleteObjectFromGcs(key);
          }
          throw txErr;
        }

        if (result.allPaidPush) {
          void sendWebPushToUsers(result.allPaidPush.recipientUserIds, {
            title: result.allPaidPush.titleEn,
            body: result.allPaidPush.messageEn,
            url: '/',
            tag: `all-payouts-${requestId}`,
            entityType: 'assistance_payout',
            entityId: requestId,
          });
        }

        return res.json({
          alreadyPaid: result.alreadyPaid,
          transactionId: result.transactionId,
          transactionNumber: result.transactionNumber,
        });
      } catch (error: any) {
        return res.status(error.statusCode || 500).json({ error: error.message || 'Payout failed.' });
      }
    }
  );

  // ============================================================================
  // 8. TREASURY, LEDGER & UAE MONTHLY SETTLEMENTS
  // ============================================================================
  router.get(
    '/treasury/overview',
    requireAuth,
    requireRole('admin', 'treasurer', 'auditor'),
    async (_req: AuthedRequest, res) => {
      try {
        const balances = await getAccountBalances(db);
        const recentTxns = await db
          .select()
          .from(fundTransactions)
          .orderBy(desc(fundTransactions.postedAt))
          .limit(60);

        const txnIds = recentTxns.map((t) => t.id);
        const entries =
          txnIds.length > 0
            ? await db
                .select({
                  id: ledgerEntries.id,
                  fundTransactionId: ledgerEntries.fundTransactionId,
                  accountCode: fundAccounts.accountCode,
                  accountName: fundAccounts.accountName,
                  side: ledgerEntries.side,
                  accountCurrencyCode: ledgerEntries.accountCurrencyCode,
                  transactionAmount: ledgerEntries.transactionAmount,
                  functionalAmountInr: ledgerEntries.functionalAmountInr,
                  exchangeRateToInr: ledgerEntries.exchangeRateToInr,
                })
                .from(ledgerEntries)
                .innerJoin(fundAccounts, eq(ledgerEntries.fundAccountId, fundAccounts.id))
                .where(inArray(ledgerEntries.fundTransactionId, txnIds))
            : [];

        const entryMap = new Map<string, typeof entries>();
        for (const e of entries) {
          const list = entryMap.get(e.fundTransactionId) || [];
          list.push(e);
          entryMap.set(e.fundTransactionId, list);
        }

        return res.json({
          accounts: balances,
          transactions: recentTxns.map((t) => ({
            ...t,
            entries: entryMap.get(t.id) || [],
          })),
        });
      } catch (error) {
        console.error('Treasury overview failed:', error);
        return res.status(500).json({ error: 'Failed to load treasury ledger.' });
      }
    }
  );

  router.post(
    '/treasury/transactions',
    requireAuth,
    requireRole('treasurer', 'admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        if (!(await checkDistributedRateLimit(`treasury-txn:${auth.userAccountId}`, 40, 15 * 60_000))) {
          return res.status(429).json({ error: 'Too many treasury requests. Please wait and retry.' });
        }
        const body = req.body || {};
        const txnType = body.transactionType === 'inflow' ? 'inflow' : 'expense';
        const currencyCode = isValidCurrency(body.currencyCode) ? body.currencyCode : 'INR';
        const assetAccountCode = String(
          body.assetAccountCode || (currencyCode === 'AED' ? '1030' : '1010')
        );
        const amountNum = Number(body.amount);
        const transactionDate = String(body.transactionDate || new Date().toISOString().slice(0, 10));
        const description = String(body.description || '').trim();
        const idempotencyKey = String(body.idempotencyKey || `manual-${crypto.randomUUID()}`);

        if (!isValidIsoDate(transactionDate)) {
          return res.status(400).json({ error: 'Transaction date must be in YYYY-MM-DD format.' });
        }
        if (!Number.isFinite(amountNum) || amountNum <= 0 || !description) {
          return res.status(400).json({ error: 'Positive amount and description are required.' });
        }

        const amountMinor = toMinorUnits(amountNum);
        const rate = currencyCode === 'INR' ? 1 : DEFAULT_AED_TO_INR_REPORTING_RATE;
        const functionalInrMinor = Math.round(amountMinor * rate);

        const result = await db.transaction(async (tx) => {
          const balances = await getAccountBalances(tx);
          const assetAcc = balances.find((a) => a.accountCode === assetAccountCode);
          if (!assetAcc || assetAcc.accountType !== 'asset' || assetAcc.currencyCode !== currencyCode) {
            throw Object.assign(new Error('Invalid asset account for currency.'), { statusCode: 400 });
          }

          if (txnType === 'expense' && toMinorUnits(assetAcc.balance) < amountMinor) {
            throw Object.assign(
              new Error(`Insufficient balance in ${assetAcc.accountName}.`),
              { statusCode: 409 }
            );
          }

          const counterAccountCode =
            txnType === 'inflow' ? (currencyCode === 'AED' ? '4020' : '4030') : '5040';

          const lines =
            txnType === 'inflow'
              ? [
                  {
                    accountCode: assetAccountCode,
                    side: 'debit' as const,
                    transactionAmountMinor: amountMinor,
                    functionalAmountInrMinor: functionalInrMinor,
                    exchangeRateToInr: rate,
                  },
                  {
                    accountCode: counterAccountCode,
                    side: 'credit' as const,
                    transactionAmountMinor: amountMinor,
                    functionalAmountInrMinor: functionalInrMinor,
                    exchangeRateToInr: rate,
                  },
                ]
              : [
                  {
                    accountCode: counterAccountCode,
                    side: 'debit' as const,
                    transactionAmountMinor: amountMinor,
                    functionalAmountInrMinor: functionalInrMinor,
                    exchangeRateToInr: rate,
                  },
                  {
                    accountCode: assetAccountCode,
                    side: 'credit' as const,
                    transactionAmountMinor: amountMinor,
                    functionalAmountInrMinor: functionalInrMinor,
                    exchangeRateToInr: rate,
                  },
                ];

          const posted = await postBalancedTransaction(tx, {
            transactionType: txnType,
            transactionDate,
            referenceType: 'treasury_manual',
            description,
            idempotencyKey,
            postedByUserId: auth.userAccountId,
            lines,
          });

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'fund_transaction',
            entityId: posted.transactionId,
            fundTransactionId: posted.transactionId,
            action: `treasury_${txnType}_posted`,
            newValues: {
              transactionNumber: posted.transactionNumber,
              amount: amountNum.toFixed(2),
              currencyCode,
              description,
            },
          });

          return posted;
        });

        return res.status(201).json(result);
      } catch (error: any) {
        return res
          .status(error.statusCode || 500)
          .json({ error: error.message || 'Failed to record treasury transaction.' });
      }
    }
  );

  router.post(
    '/treasury/transactions/:id/reverse',
    requireAuth,
    requireRole('treasurer', 'admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const txnId = String(req.params.id || '').trim();
        if (!isValidUuid(txnId)) {
          return res.status(400).json({ error: 'Invalid transaction ID.' });
        }
        const reason = String(req.body?.reason || '').trim();
        if (!reason) {
          return res.status(400).json({ error: 'Reversal reason is required.' });
        }

        const result = await db.transaction(async (tx) => {
          const lockedTxns = await tx.execute(
            sql`SELECT * FROM fund_transactions WHERE id = ${txnId} FOR UPDATE`
          );
          const origRow = lockedTxns.rows[0] as Record<string, any> | undefined;
          if (!origRow) {
            throw Object.assign(new Error('Transaction not found.'), { statusCode: 404 });
          }
          const orig = {
            id: String(origRow.id),
            transactionNumber: String(origRow.transaction_number),
            transactionType: String(origRow.transaction_type),
            status: String(origRow.status),
            referenceType: origRow.reference_type ? String(origRow.reference_type) : null,
            referenceId: origRow.reference_id ? String(origRow.reference_id) : null,
          };
          if (orig.status === 'reversed') {
            throw Object.assign(new Error('Transaction is already reversed.'), { statusCode: 409 });
          }
          if (orig.transactionType === 'reversal') {
            throw Object.assign(new Error('Cannot reverse a reversal journal.'), { statusCode: 409 });
          }

          const origLines = await tx
            .select({
              accountCode: fundAccounts.accountCode,
              side: ledgerEntries.side,
              transactionAmount: ledgerEntries.transactionAmount,
              functionalAmountInr: ledgerEntries.functionalAmountInr,
              exchangeRateToInr: ledgerEntries.exchangeRateToInr,
            })
            .from(ledgerEntries)
            .innerJoin(fundAccounts, eq(ledgerEntries.fundAccountId, fundAccounts.id))
            .where(eq(ledgerEntries.fundTransactionId, txnId));

          const reversedLines = origLines.map((l) => ({
            accountCode: l.accountCode,
            side: (l.side === 'debit' ? 'credit' : 'debit') as 'debit' | 'credit',
            transactionAmountMinor: toMinorUnits(l.transactionAmount),
            functionalAmountInrMinor: toMinorUnits(l.functionalAmountInr),
            exchangeRateToInr: Number(l.exchangeRateToInr),
            description: `Reversal of ${orig.transactionNumber}: ${reason}`,
          }));

          const posted = await postBalancedTransaction(tx, {
            transactionType: 'reversal',
            transactionDate: new Date().toISOString().slice(0, 10),
            referenceType: 'reversal',
            referenceId: orig.id,
            description: `Reversal of ${orig.transactionNumber} · ${reason}`,
            idempotencyKey: `reverse-${orig.id}`,
            postedByUserId: auth.userAccountId,
            reversalOfTransactionId: orig.id,
            lines: reversedLines,
          });

          await tx
            .update(fundTransactions)
            .set({ status: 'reversed' })
            .where(eq(fundTransactions.id, orig.id));

          if (orig.referenceType === 'uae_settlement' && orig.referenceId) {
            await tx
              .update(monthlyUaeSettlements)
              .set({ status: 'reversed', updatedAt: new Date(), updatedBy: auth.userAccountId })
              .where(eq(monthlyUaeSettlements.id, orig.referenceId));
          }

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'fund_transaction',
            entityId: orig.id,
            fundTransactionId: posted.transactionId,
            action: 'transaction_reversed',
            oldValues: { status: 'posted', originalTransactionNumber: orig.transactionNumber },
            newValues: { status: 'reversed', reversalTransactionNumber: posted.transactionNumber },
            reason,
          });

          return posted;
        });

        return res.json(result);
      } catch (error: any) {
        return res.status(error.statusCode || 500).json({ error: error.message || 'Reversal failed.' });
      }
    }
  );

  router.get(
    '/treasury/settlements',
    requireAuth,
    requireRole('treasurer', 'admin', 'auditor'),
    async (req: AuthedRequest, res) => {
      try {
        const month = String(req.query.month || new Date().toISOString().slice(0, 7));
        const monthPrefix = `${month}%`;

        const confirmedAedRows = await db
          .select({
            id: paymentSubmissions.id,
            memberNumber: members.memberNumber,
            memberNameEn: members.fullNameEn,
            paymentDate: paymentSubmissions.paymentDate,
            amount: paymentSubmissions.amount,
            transactionReference: paymentSubmissions.transactionReference,
          })
          .from(paymentSubmissions)
          .innerJoin(members, eq(paymentSubmissions.memberId, members.id))
          .where(
            and(
              eq(paymentSubmissions.status, 'approved'),
              eq(paymentSubmissions.currencyCode, 'AED'),
              sql`${paymentSubmissions.paymentDate} LIKE ${monthPrefix}`
            )
          )
          .orderBy(paymentSubmissions.paymentDate);

        const totalAedMinor = confirmedAedRows.reduce(
          (acc, row) => acc + toMinorUnits(row.amount),
          0
        );

        const settlements = await db
          .select()
          .from(monthlyUaeSettlements)
          .orderBy(desc(monthlyUaeSettlements.settlementMonth))
          .limit(36);

        return res.json({
          month,
          totalAedCollected: fromMinorUnits(totalAedMinor),
          confirmedAedPayments: confirmedAedRows,
          settlements,
        });
      } catch (error) {
        console.error('Fetch settlements failed:', error);
        return res.status(500).json({ error: 'Failed to load UAE settlements.' });
      }
    }
  );

  router.post(
    '/treasury/settlements/confirm',
    requireAuth,
    requireRole('treasurer', 'admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        if (!(await checkDistributedRateLimit(`uae-settle:${auth.userAccountId}`, 20, 15 * 60_000))) {
          return res.status(429).json({ error: 'Too many settlement requests. Please wait and retry.' });
        }
        const body = req.body || {};
        const month = String(body.month || '');
        if (!/^\d{4}-\d{2}$/.test(month)) {
          return res.status(400).json({ error: 'Settlement month must be YYYY-MM.' });
        }
        const settlementMonthKey = `${month}-01`;
        const rate = Number(body.exchangeRateInrPerAed);
        const bankReference = String(body.bankReference || '').trim();
        const txCharge = Number(body.transactionCharge ?? 0);
        const txChargeCur = isValidCurrency(body.transactionChargeCurrency)
          ? body.transactionChargeCurrency
          : 'INR';
        const taxAmt = Number(body.taxAmount ?? 0);
        const taxCur = isValidCurrency(body.taxCurrency) ? body.taxCurrency : 'INR';
        const otherAmt = Number(body.otherCharges ?? 0);
        const otherCur = isValidCurrency(body.otherChargesCurrency)
          ? body.otherChargesCurrency
          : 'INR';
        const idempotencyKey = `uae-settle-${month}`;

        if (!Number.isFinite(rate) || rate <= 0 || rate > 10000 || !bankReference) {
          return res.status(400).json({
            error: 'Valid positive exchange rate (<= 10,000) and bank reference are required.',
          });
        }
        for (const [label, val] of [
          ['Transaction charge', txCharge],
          ['Tax amount', taxAmt],
          ['Other charges', otherAmt],
        ] as const) {
          if (!Number.isFinite(val) || val < 0 || val > 10_000_000) {
            return res.status(400).json({
              error: `${label} must be a finite number between 0 and 10,000,000.`,
            });
          }
        }

        const result = await db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext(${'uae-settle:' + settlementMonthKey}))`
          );

          const [existing] = await tx
            .select()
            .from(monthlyUaeSettlements)
            .where(eq(monthlyUaeSettlements.settlementMonth, settlementMonthKey))
            .limit(1);

          if (existing && existing.status === 'confirmed') {
            throw Object.assign(
              new Error(`Settlement for ${month} is already confirmed (${existing.bankReference}).`),
              { statusCode: 409 }
            );
          }

          const monthPrefix = `${month}%`;
          const aedSumRow = await tx
            .select({ total: sql<string>`COALESCE(SUM(${paymentSubmissions.amount}), 0)` })
            .from(paymentSubmissions)
            .where(
              and(
                eq(paymentSubmissions.status, 'approved'),
                eq(paymentSubmissions.currencyCode, 'AED'),
                sql`${paymentSubmissions.paymentDate} LIKE ${monthPrefix}`
              )
            );

          const totalAedMinor = toMinorUnits(aedSumRow[0]?.total ?? 0);
          if (totalAedMinor <= 0) {
            throw Object.assign(
              new Error(`No confirmed AED collections found for ${month}.`),
              { statusCode: 400 }
            );
          }

          // Check UAE Collection AED account has enough balance
          const balances = await getAccountBalances(tx);
          const uaeAcc = balances.find((a) => a.accountCode === '1030');
          if (!uaeAcc || toMinorUnits(uaeAcc.balance) < totalAedMinor) {
            throw Object.assign(
              new Error(
                `UAE Collection AED balance (${uaeAcc?.balance ?? '0.00'}) is lower than settlement total (${fromMinorUnits(totalAedMinor)}).`
              ),
              { statusCode: 409 }
            );
          }

          const grossInrMinor = Math.round(totalAedMinor * rate);
          const toInrMinor = (amt: number, cur: 'INR' | 'AED') =>
            cur === 'INR' ? toMinorUnits(amt) : Math.round(toMinorUnits(amt) * rate);

          const chargesInrMinor =
            toInrMinor(txCharge, txChargeCur) +
            toInrMinor(taxAmt, taxCur) +
            toInrMinor(otherAmt, otherCur);

          const netInrMinor = grossInrMinor - chargesInrMinor;
          if (netInrMinor <= 0) {
            throw Object.assign(
              new Error('Total charges cannot equal or exceed gross INR settlement amount.'),
              { statusCode: 400 }
            );
          }

          const settlementId = existing?.id || crypto.randomUUID();

          const lines: Parameters<typeof postBalancedTransaction>[1]['lines'] = [
            {
              accountCode: '1010',
              side: 'debit',
              transactionAmountMinor: netInrMinor,
              functionalAmountInrMinor: netInrMinor,
              exchangeRateToInr: 1,
              description: `Net INR settled for ${month}`,
            },
            {
              accountCode: '1030',
              side: 'credit',
              transactionAmountMinor: totalAedMinor,
              functionalAmountInrMinor: grossInrMinor,
              exchangeRateToInr: rate,
              description: `AED settled for ${month} @ ${rate}`,
            },
          ];

          if (chargesInrMinor > 0) {
            lines.push({
              accountCode: '5030',
              side: 'debit',
              transactionAmountMinor: chargesInrMinor,
              functionalAmountInrMinor: chargesInrMinor,
              exchangeRateToInr: 1,
              description: `Remittance, tax & bank charges for ${month}`,
            });
          }

          const posted = await postBalancedTransaction(tx, {
            transactionType: 'uae_settlement',
            transactionDate: new Date().toISOString().slice(0, 10),
            referenceType: 'uae_settlement',
            referenceId: settlementId,
            description: `UAE Settlement ${month} · AED ${fromMinorUnits(totalAedMinor)} @ ${rate} · Ref ${bankReference}`,
            idempotencyKey: `${idempotencyKey}-${existing ? 're' : 'init'}`,
            postedByUserId: auth.userAccountId,
            lines,
          });

          const payloadValues = {
            id: settlementId,
            settlementMonth: settlementMonthKey,
            totalAedCollected: fromMinorUnits(totalAedMinor),
            exchangeRateInrPerAed: rate.toFixed(8),
            grossInrAmount: fromMinorUnits(grossInrMinor),
            transactionCharge: txCharge.toFixed(2),
            transactionChargeCurrency: txChargeCur,
            taxAmount: taxAmt.toFixed(2),
            taxCurrency: taxCur,
            otherCharges: otherAmt.toFixed(2),
            otherChargesCurrency: otherCur,
            totalChargesInr: fromMinorUnits(chargesInrMinor),
            netInrAmount: fromMinorUnits(netInrMinor),
            bankReference,
            status: 'confirmed',
            fundTransactionId: posted.transactionId,
            updatedAt: new Date(),
            updatedBy: auth.userAccountId,
          };

          const [saved] = existing
            ? await tx
                .update(monthlyUaeSettlements)
                .set(payloadValues)
                .where(eq(monthlyUaeSettlements.id, existing.id))
                .returning()
            : await tx
                .insert(monthlyUaeSettlements)
                .values({ ...payloadValues, createdBy: auth.userAccountId })
                .returning();

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'uae_settlement',
            entityId: saved.id,
            fundTransactionId: posted.transactionId,
            action: 'uae_settlement_confirmed',
            newValues: {
              month,
              totalAedCollected: saved.totalAedCollected,
              exchangeRate: rate,
              netInrAmount: saved.netInrAmount,
              bankReference,
              transactionNumber: posted.transactionNumber,
            },
          });

          return { settlement: saved, transactionNumber: posted.transactionNumber };
        });

        return res.status(201).json(result);
      } catch (error: any) {
        const pgCode = error?.code || error?.cause?.code;
        if (pgCode === '23505') {
          return res.status(409).json({
            error: 'Settlement for this month is already confirmed.',
          });
        }
        const statusCode = Number(error?.statusCode) || 500;
        if (statusCode === 500) {
          console.error('Settlement confirmation failed:', error);
          return res.status(500).json({ error: 'Settlement confirmation failed.' });
        }
        return res
          .status(statusCode)
          .json({ error: error.message || 'Settlement confirmation failed.' });
      }
    }
  );

  // ============================================================================
  // 9. AUDIT LOGS & PRIVACY-SAFE CSV EXPORT
  // ============================================================================
  router.get(
    '/audit',
    requireAuth,
    requireRole('auditor', 'admin'),
    async (req: AuthedRequest, res) => {
      try {
        const userId = req.query.userId ? String(req.query.userId).trim() : null;
        if (userId && !isValidUuid(userId)) {
          return res.status(400).json({ error: 'Invalid user ID filter.' });
        }
        const roleCode = req.query.roleCode ? String(req.query.roleCode) : null;
        const action = req.query.action ? String(req.query.action) : null;
        const entityType = req.query.entityType ? String(req.query.entityType) : null;
        const dateFrom = req.query.dateFrom ? String(req.query.dateFrom).trim() : null;
        const dateTo = req.query.dateTo ? String(req.query.dateTo).trim() : null;
        if ((dateFrom && !isValidIsoDate(dateFrom)) || (dateTo && !isValidIsoDate(dateTo))) {
          return res.status(400).json({ error: 'Dates must be in YYYY-MM-DD format.' });
        }
        const mode = req.query.mode === 'distinct_transactions' ? 'distinct_transactions' : 'activities';
        const limit = Math.min(Math.max(Number(req.query.limit || 25), 1), 100);
        const offset = Math.max(Number(req.query.offset || 0), 0);

        const conditions = [];
        if (userId) conditions.push(eq(auditLogs.actorUserId, userId));
        if (roleCode) {
          conditions.push(sql`${auditLogs.actorRoleCodes} @> ARRAY[${roleCode}]::text[]`);
        }
        if (action) conditions.push(eq(auditLogs.action, action));
        if (entityType) conditions.push(eq(auditLogs.entityType, entityType));
        if (dateFrom) conditions.push(gte(auditLogs.performedAt, new Date(`${dateFrom}T00:00:00Z`)));
        if (dateTo) conditions.push(lte(auditLogs.performedAt, new Date(`${dateTo}T23:59:59Z`)));
        if (mode === 'distinct_transactions') {
          conditions.push(sql`${auditLogs.fundTransactionId} IS NOT NULL`);
        }

        const auth = req.auth!;
        await recordAudit(db, {
          actorUserId: auth.userAccountId,
          actorMemberId: auth.memberId,
          actorUsername: auth.username,
          actorRoleCodes: auth.roles,
          entityType: 'audit_log',
          entityId: auth.userAccountId,
          action: 'audit_logs_viewed',
          newValues: {
            mode,
            limit,
            offset,
            hasUserFilter: Boolean(userId),
            hasRoleFilter: Boolean(roleCode),
            entityType,
          },
        });

        if (mode === 'distinct_transactions') {
          // Deduplicate by fundTransactionId, selecting latest event per transaction (UC-11 / FR-AUD-005)
          const rawRows = await db
            .select()
            .from(auditLogs)
            .where(conditions.length > 0 ? and(...conditions) : undefined)
            .orderBy(desc(auditLogs.performedAt))
            .limit(200);

          const seen = new Set<string>();
          const distinct = [];
          for (const row of rawRows) {
            if (!row.fundTransactionId || seen.has(row.fundTransactionId)) continue;
            seen.add(row.fundTransactionId);
            distinct.push(row);
            if (distinct.length >= limit) break;
          }
          return res.json({ logs: distinct, mode });
        }

        const logs = await db
          .select()
          .from(auditLogs)
          .where(conditions.length > 0 ? and(...conditions) : undefined)
          .orderBy(desc(auditLogs.performedAt))
          .limit(limit)
          .offset(offset);

        const actors = await db
          .select({
            id: userAccounts.id,
            username: userAccounts.username,
            fullNameEn: members.fullNameEn,
          })
          .from(userAccounts)
          .leftJoin(members, eq(userAccounts.memberId, members.id))
          .orderBy(userAccounts.username);

        return res.json({ logs, actors, mode });
      } catch (error) {
        console.error('Fetch audit logs failed:', error);
        return res.status(500).json({ error: 'Failed to load audit logs.' });
      }
    }
  );

  router.get(
    '/audit/export',
    requireAuth,
    requireRole('auditor', 'admin'),
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const userId = req.query.userId ? String(req.query.userId).trim() : null;
        if (userId && !isValidUuid(userId)) {
          return res.status(400).json({ error: 'Invalid user ID filter.' });
        }
        const roleCode = req.query.roleCode ? String(req.query.roleCode) : null;
        const conditions = [];
        if (userId) conditions.push(eq(auditLogs.actorUserId, userId));
        if (roleCode) {
          conditions.push(sql`${auditLogs.actorRoleCodes} @> ARRAY[${roleCode}]::text[]`);
        }

        const logs = await db
          .select()
          .from(auditLogs)
          .where(conditions.length > 0 ? and(...conditions) : undefined)
          .orderBy(desc(auditLogs.performedAt))
          .limit(500);

        await recordAudit(db, {
          actorUserId: auth.userAccountId,
          actorMemberId: auth.memberId,
          actorUsername: auth.username,
          actorRoleCodes: auth.roles,
          entityType: 'audit_log',
          entityId: auth.userAccountId,
          action: 'audit_report_exported',
          newValues: {
            exportedRows: logs.length,
            hasUserFilter: Boolean(userId),
            hasRoleFilter: Boolean(roleCode),
          },
        });

        const header = [
          'Timestamp (UTC)',
          'Actor Username',
          'Role Snapshot',
          'Action',
          'Entity Type',
          'Entity ID',
          'Transaction ID',
          'Reason',
        ]
          .map(sanitizeCsvCell)
          .join(',');

        const lines = logs.map((l) =>
          [
            l.performedAt.toISOString(),
            l.actorUsername || 'system',
            l.actorRoleCodes.join('; '),
            l.action,
            l.entityType,
            l.entityId,
            l.fundTransactionId || '',
            l.reason || '',
          ]
            .map(sanitizeCsvCell)
            .join(',')
        );

        const csv = [header, ...lines].join('\n');
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="village-fund-audit-report.csv"');
        return res.send(csv);
      } catch (error) {
        console.error('Audit CSV export failed:', error);
        return res.status(500).json({ error: 'Failed to export audit report.' });
      }
    }
  );

  // ============================================================================
  // STREETS DIRECTORY (ADMIN-MANAGED BILINGUAL LIST)
  // ============================================================================
  router.get('/streets', requireAuth, async (_req: AuthedRequest, res) => {
    try {
      await ensureReferenceData();
      const rows = await db
        .select({
          id: streets.id,
          nameEn: streets.nameEn,
          nameTa: streets.nameTa,
          status: streets.status,
        })
        .from(streets)
        .where(eq(streets.status, 'active'))
        .orderBy(asc(streets.nameEn));
      return res.json({ streets: rows });
    } catch (error) {
      console.error('Fetch active streets error:', error);
      return res.status(500).json({ error: 'Failed to load streets.' });
    }
  });

  router.get(
    '/admin/streets',
    requireAuth,
    requireRole('admin'),
    async (_req: AuthedRequest, res) => {
      try {
        await ensureReferenceData();
        const rows = await db
          .select()
          .from(streets)
          .orderBy(asc(streets.status), asc(streets.nameEn));
        return res.json({ streets: rows });
      } catch (error) {
        console.error('Fetch admin streets error:', error);
        return res.status(500).json({ error: 'Failed to load streets.' });
      }
    }
  );

  router.post(
    '/admin/streets',
    requireAuth,
    requireRole('admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const nameEn = String(req.body?.nameEn || '').trim().slice(0, 120);
        const nameTa = String(req.body?.nameTa || '').trim().slice(0, 120);
        const status = req.body?.status === 'inactive' ? 'inactive' : 'active';

        if (!nameEn || !nameTa) {
          return res.status(400).json({
            error: 'Both English (EN) and Tamil (TA) street names are required.',
          });
        }

        const existing = await db
          .select({ id: streets.id })
          .from(streets)
          .where(sql`LOWER(${streets.nameEn}) = LOWER(${nameEn})`)
          .limit(1);
        if (existing.length > 0) {
          return res.status(409).json({ error: 'A street with this English name already exists.' });
        }

        const created = await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(streets)
            .values({
              nameEn,
              nameTa,
              status,
              createdBy: auth.userAccountId,
              updatedBy: auth.userAccountId,
            })
            .returning();

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'street',
            entityId: row.id,
            action: 'street_created',
            newValues: { nameEn, nameTa, status },
          });

          return row;
        });

        return res.status(201).json({ street: created });
      } catch (error: any) {
        console.error('Create street error:', error);
        return res.status(400).json({ error: error.message || 'Failed to create street.' });
      }
    }
  );

  router.patch(
    '/admin/streets/:id',
    requireAuth,
    requireRole('admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const id = String(req.params.id || '').trim();
        if (!isValidUuid(id)) {
          return res.status(400).json({ error: 'Invalid street ID.' });
        }

        const [existing] = await db.select().from(streets).where(eq(streets.id, id)).limit(1);
        if (!existing) {
          return res.status(404).json({ error: 'Street not found.' });
        }

        const nameEn =
          req.body?.nameEn !== undefined
            ? String(req.body.nameEn).trim().slice(0, 120)
            : existing.nameEn;
        const nameTa =
          req.body?.nameTa !== undefined
            ? String(req.body.nameTa).trim().slice(0, 120)
            : existing.nameTa;
        const status =
          req.body?.status === 'active' || req.body?.status === 'inactive'
            ? req.body.status
            : existing.status;

        if (!nameEn || !nameTa) {
          return res.status(400).json({
            error: 'Both English (EN) and Tamil (TA) street names are required.',
          });
        }

        const duplicate = await db
          .select({ id: streets.id })
          .from(streets)
          .where(sql`LOWER(${streets.nameEn}) = LOWER(${nameEn}) AND ${streets.id} <> ${id}`)
          .limit(1);
        if (duplicate.length > 0) {
          return res
            .status(409)
            .json({ error: 'Another street with this English name already exists.' });
        }

        const updated = await db.transaction(async (tx) => {
          const [row] = await tx
            .update(streets)
            .set({
              nameEn,
              nameTa,
              status,
              updatedAt: new Date(),
              updatedBy: auth.userAccountId,
            })
            .where(eq(streets.id, id))
            .returning();

          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'street',
            entityId: row.id,
            action: 'street_updated',
            oldValues: {
              nameEn: existing.nameEn,
              nameTa: existing.nameTa,
              status: existing.status,
            },
            newValues: { nameEn, nameTa, status },
          });

          return row;
        });

        return res.json({ street: updated });
      } catch (error: any) {
        console.error('Update street error:', error);
        return res.status(400).json({ error: error.message || 'Failed to update street.' });
      }
    }
  );

  router.delete(
    '/admin/streets/:id',
    requireAuth,
    requireRole('admin'),
    requireSsoForPrivileged,
    async (req: AuthedRequest, res) => {
      try {
        const auth = req.auth!;
        const id = String(req.params.id || '').trim();
        if (!isValidUuid(id)) {
          return res.status(400).json({ error: 'Invalid street ID.' });
        }

        const [existing] = await db.select().from(streets).where(eq(streets.id, id)).limit(1);
        if (!existing) {
          return res.status(404).json({ error: 'Street not found.' });
        }

        const [used] = await db
          .select({ count: sql<number>`COUNT(*)::int` })
          .from(members)
          .where(sql`LOWER(${members.streetEn}) = LOWER(${existing.nameEn})`);

        if ((used?.count ?? 0) > 0) {
          return res.status(409).json({
            error: 'Street is assigned to existing members. Mark it Inactive instead.',
          });
        }

        await db.transaction(async (tx) => {
          await tx.delete(streets).where(eq(streets.id, id));
          await recordAudit(tx, {
            actorUserId: auth.userAccountId,
            actorMemberId: auth.memberId,
            actorUsername: auth.username,
            actorRoleCodes: auth.roles,
            entityType: 'street',
            entityId: id,
            action: 'street_deleted',
            oldValues: {
              nameEn: existing.nameEn,
              nameTa: existing.nameTa,
              status: existing.status,
            },
          });
        });

        return res.json({ ok: true });
      } catch (error: any) {
        console.error('Delete street error:', error);
        return res.status(400).json({ error: error.message || 'Failed to delete street.' });
      }
    }
  );

  return router;
}
