import 'dotenv/config';
import crypto from 'crypto';
import { inArray, sql } from 'drizzle-orm';
import { db } from '../../src/db/index.ts';
import {
  attachments,
  contributionDues,
  memberRoles,
  members,
  paymentSubmissions,
  rateLimitBuckets,
  roles,
  userAccounts,
} from '../../src/db/schema.ts';
import { hashPassword } from '../../src/server/crypto.ts';
import { ensureReferenceData } from '../../src/server/seed.ts';

function randomStrongPassword(): string {
  return `E2e!${crypto.randomBytes(12).toString('hex')}`;
}

async function createDisposableUser(params: {
  runTag: string;
  key: string;
  fullNameEn: string;
  roleCodes: string[];
  contributionFrequency?: 'monthly' | 'yearly' | 'non_contributor';
}) {
  const password = randomStrongPassword();
  const username = `e2e_sec_${params.key}_${params.runTag}`;
  const memberNumber = `E2E-${params.key.toUpperCase()}-${params.runTag}`;
  const email = `${username}@example.invalid`;
  const freq = params.contributionFrequency || 'monthly';

  const roleRows = await db.select().from(roles).where(inArray(roles.code, params.roleCodes));
  const [member] = await db
    .insert(members)
    .values({
      memberNumber,
      fullNameEn: params.fullNameEn,
      email,
      contributionFrequency: freq,
      expectedContributionAmount: freq === 'non_contributor' ? '0.00' : '500.00',
      expectedContributionCurrency: 'INR',
      status: 'active',
    })
    .returning();

  const [account] = await db
    .insert(userAccounts)
    .values({
      memberId: member.id,
      username,
      recoveryEmail: email,
      passwordHash: hashPassword(password),
      status: 'active',
    })
    .returning();

  for (const r of roleRows) {
    await db
      .insert(memberRoles)
      .values({
        memberId: member.id,
        roleId: r.id,
        assignedBy: account.id,
      })
      .onConflictDoNothing();
  }

  return { username, password, memberId: member.id, userAccountId: account.id };
}

export default async function globalSetup() {
  const hasDbConfig = Boolean(process.env.SQL_HOST || process.env.DATABASE_URL);
  if (!hasDbConfig) {
    return;
  }

  const runTag = crypto.randomBytes(4).toString('hex');
  process.env.E2E_RUN_TAG = runTag;

  await ensureReferenceData();

  await db
    .delete(rateLimitBuckets)
    .where(
      sql`${rateLimitBuckets.bucketKey} LIKE 'forgot-%' OR ${rateLimitBuckets.bucketKey} LIKE 'login%' OR ${rateLimitBuckets.bucketKey} LIKE 'public-asst:%'`
    );

  if (!process.env.E2E_ADMIN_USERNAME || !process.env.E2E_ADMIN_PASSWORD) {
    const admin = await createDisposableUser({
      runTag,
      key: 'adm',
      fullNameEn: 'E2E Disposable Admin',
      roleCodes: ['admin', 'member'],
    });
    process.env.E2E_ADMIN_USERNAME = admin.username;
    process.env.E2E_ADMIN_PASSWORD = admin.password;
    process.env.E2E_DISPOSABLE_ADMIN = '1';
  }

  const mem1 = await createDisposableUser({
    runTag,
    key: 'm1',
    fullNameEn: 'E2E Member One',
    roleCodes: ['member'],
  });
  process.env.E2E_MEMBER_USERNAME = mem1.username;
  process.env.E2E_MEMBER_PASSWORD = mem1.password;
  process.env.E2E_MEMBER_ID = mem1.memberId;

  const mem2 = await createDisposableUser({
    runTag,
    key: 'm2',
    fullNameEn: 'E2E Member Two',
    roleCodes: ['member'],
  });
  process.env.E2E_OTHER_MEMBER_ID = mem2.memberId;

  const [otherDue] = await db
    .insert(contributionDues)
    .values({
      memberId: mem2.memberId,
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      dueAmount: '500.00',
      currencyCode: 'INR',
      dueDate: '2026-11-10',
      status: 'unpaid',
    })
    .returning();
  process.env.E2E_OTHER_DUE_ID = otherDue.id;

  const [otherPayment] = await db
    .insert(paymentSubmissions)
    .values({
      memberId: mem2.memberId,
      contributionDueId: otherDue.id,
      submittedByUserId: mem2.userAccountId,
      paymentDate: '2026-11-05',
      amount: '500.00',
      currencyCode: 'INR',
      paymentMethod: 'upi',
      transactionReference: `E2E-REF-${runTag}`,
      status: 'pending',
      createdBy: mem2.userAccountId,
      updatedBy: mem2.userAccountId,
    })
    .returning();

  const tinyPngBase64 = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]).toString('base64');
  const [otherAtt] = await db
    .insert(attachments)
    .values({
      entityType: 'payment_submission',
      entityId: otherPayment.id,
      fileName: `receipt_${runTag}.png`,
      mimeType: 'image/png',
      sizeBytes: 16,
      fileDataBase64: tinyPngBase64,
      uploadedByUserId: mem2.userAccountId,
    })
    .returning();
  process.env.E2E_OTHER_ATT_ID = otherAtt.id;

  const comm = await createDisposableUser({
    runTag,
    key: 'com',
    fullNameEn: 'E2E Committee Voter',
    roleCodes: ['committee_member', 'member'],
  });
  process.env.E2E_COMMITTEE_USERNAME = comm.username;
  process.env.E2E_COMMITTEE_PASSWORD = comm.password;
  process.env.E2E_COMMITTEE_MEMBER_ID = comm.memberId;

  const tre = await createDisposableUser({
    runTag,
    key: 'tre',
    fullNameEn: 'E2E Treasurer User',
    roleCodes: ['treasurer', 'member'],
  });
  process.env.E2E_TREASURER_USERNAME = tre.username;
  process.env.E2E_TREASURER_PASSWORD = tre.password;
  process.env.E2E_TREASURER_MEMBER_ID = tre.memberId;

  const nonContrib = await createDisposableUser({
    runTag,
    key: 'nc',
    fullNameEn: 'E2E Non Contributor',
    roleCodes: ['member'],
    contributionFrequency: 'non_contributor',
  });
  process.env.E2E_NON_CONTRIB_USERNAME = nonContrib.username;
  process.env.E2E_NON_CONTRIB_PASSWORD = nonContrib.password;
  process.env.E2E_NON_CONTRIB_MEMBER_ID = nonContrib.memberId;

  const aud = await createDisposableUser({
    runTag,
    key: 'aud',
    fullNameEn: 'E2E Auditor User',
    roleCodes: ['auditor', 'member'],
  });
  process.env.E2E_AUDITOR_USERNAME = aud.username;
  process.env.E2E_AUDITOR_PASSWORD = aud.password;
}
