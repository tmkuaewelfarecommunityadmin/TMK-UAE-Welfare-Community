import 'dotenv/config';
import { eq, inArray, or, sql } from 'drizzle-orm';
import { db, pool } from '../../src/db/index.ts';
import {
  approvalRounds,
  assistanceRequests,
  attachments,
  contributionDues,
  members,
  notifications,
  paymentSubmissions,
  pushSubscriptions,
  rateLimitBuckets,
  userAccounts,
} from '../../src/db/schema.ts';

export default async function globalTeardown() {
  const runTag = process.env.E2E_RUN_TAG;
  if (!runTag) {
    await pool.end().catch(() => {});
    return;
  }

  try {
    const publicTestReqs = await db
      .select({ id: assistanceRequests.id })
      .from(assistanceRequests)
      .where(
        or(
          eq(assistanceRequests.publicRequesterName, 'E2E XSS Safety Check'),
          eq(assistanceRequests.publicRequesterName, 'E2E Upload Test')
        )
      );
    const publicTestReqIds = publicTestReqs.map((r) => r.id);
    if (publicTestReqIds.length > 0) {
      await db
        .delete(attachments)
        .where(
          sql`${attachments.entityType} = 'assistance_request' AND ${inArray(attachments.entityId, publicTestReqIds)}`
        );
      await db
        .delete(approvalRounds)
        .where(inArray(approvalRounds.assistanceRequestId, publicTestReqIds));
      await db
        .delete(assistanceRequests)
        .where(inArray(assistanceRequests.id, publicTestReqIds));
    }

    if (process.env.E2E_OTHER_ATT_ID) {
      await db.delete(attachments).where(eq(attachments.id, process.env.E2E_OTHER_ATT_ID));
    }

    const testMembers = await db
      .select({ id: members.id })
      .from(members)
      .where(sql`${members.memberNumber} LIKE ${`E2E-%-${runTag}`}`);
    const testMemberIds = testMembers.map((m) => m.id);

    const testUsers = await db
      .select({ id: userAccounts.id })
      .from(userAccounts)
      .where(sql`${userAccounts.username} LIKE ${`e2e_sec_%_${runTag}`}`);
    const testUserIds = testUsers.map((u) => u.id);

    if (testUserIds.length > 0) {
      await db.delete(notifications).where(inArray(notifications.recipientUserId, testUserIds));
      await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.userId, testUserIds));

      const createdReqs = await db
        .select({ id: assistanceRequests.id })
        .from(assistanceRequests)
        .where(inArray(assistanceRequests.createdBy, testUserIds));
      const reqIds = createdReqs.map((r) => r.id);
      if (reqIds.length > 0) {
        await db
          .delete(attachments)
          .where(
            sql`${attachments.entityType} = 'assistance_request' AND ${inArray(attachments.entityId, reqIds)}`
          );
        await db.delete(approvalRounds).where(inArray(approvalRounds.assistanceRequestId, reqIds));
        await db.delete(assistanceRequests).where(inArray(assistanceRequests.id, reqIds));
      }
    }

    if (testMemberIds.length > 0) {
      await db
        .delete(notifications)
        .where(inArray(notifications.recipientMemberId, testMemberIds));
      await db
        .delete(paymentSubmissions)
        .where(
          or(
            inArray(paymentSubmissions.memberId, testMemberIds),
            inArray(paymentSubmissions.collectedByMemberId, testMemberIds)
          )
        );
      await db.delete(contributionDues).where(inArray(contributionDues.memberId, testMemberIds));
    }

    await db
      .delete(userAccounts)
      .where(sql`${userAccounts.username} LIKE ${`e2e_sec_%_${runTag}`}`);

    if (testMemberIds.length > 0) {
      await db.delete(members).where(inArray(members.id, testMemberIds));
    }

    // Clear test rate-limit buckets so consecutive local E2E runs start clean
    await db
      .delete(rateLimitBuckets)
      .where(
        sql`${rateLimitBuckets.bucketKey} LIKE 'forgot-%' OR ${rateLimitBuckets.bucketKey} LIKE 'login%' OR ${rateLimitBuckets.bucketKey} LIKE 'public-asst:%'`
      );
  } catch (err) {
    console.warn('E2E globalTeardown cleanup warning:', err);
  } finally {
    await pool.end().catch(() => {});
  }
}
