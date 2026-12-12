import 'dotenv/config';
import { eq, inArray, or, sql } from 'drizzle-orm';
import { db, pool } from '../../src/db/index.ts';
import {
  approvalRounds,
  assistanceApprovals,
  assistanceRequests,
  attachments,
  contributionDues,
  members,
  notifications,
  paymentSubmissions,
  pushSubscriptions,
  rateLimitBuckets,
  siteSettings,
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
          eq(assistanceRequests.publicRequesterName, 'E2E Upload Test'),
          eq(assistanceRequests.publicRequesterName, 'E2E Search Suite'),
          eq(assistanceRequests.publicRequesterName, 'E2E Track Suite')
        )
      );
    const publicTestReqIds = publicTestReqs.map((r) => r.id);
    if (publicTestReqIds.length > 0) {
      const roundRows = await db
        .select({ id: approvalRounds.id })
        .from(approvalRounds)
        .where(inArray(approvalRounds.assistanceRequestId, publicTestReqIds));
      const roundIds = roundRows.map((r) => r.id);
      if (roundIds.length > 0) {
        const voteRows = await db
          .select({ id: assistanceApprovals.id })
          .from(assistanceApprovals)
          .where(inArray(assistanceApprovals.approvalRoundId, roundIds));
        const voteIds = voteRows.map((v) => v.id);
        if (voteIds.length > 0) {
          await db
            .delete(attachments)
            .where(
              sql`${attachments.entityType} = 'assistance_approval' AND ${inArray(attachments.entityId, voteIds)}`
            );
        }
        await db
          .delete(assistanceApprovals)
          .where(inArray(assistanceApprovals.approvalRoundId, roundIds));
      }
      await db
        .delete(attachments)
        .where(
          sql`${attachments.entityType} IN ('assistance_request', 'assistance_payout') AND ${inArray(attachments.entityId, publicTestReqIds)}`
        );
      await db
        .delete(approvalRounds)
        .where(inArray(approvalRounds.assistanceRequestId, publicTestReqIds));
      await db
        .delete(assistanceRequests)
        .where(inArray(assistanceRequests.id, publicTestReqIds));
    }

    await db.update(siteSettings).set({ publicAssistanceEnabled: true });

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
            sql`${attachments.entityType} IN ('assistance_request', 'assistance_payout') AND ${inArray(attachments.entityId, reqIds)}`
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
