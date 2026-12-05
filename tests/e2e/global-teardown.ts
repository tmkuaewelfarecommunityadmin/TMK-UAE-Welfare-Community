import 'dotenv/config';
import { eq, inArray, sql } from 'drizzle-orm';
import { db, pool } from '../../src/db/index.ts';
import {
  assistanceRequests,
  attachments,
  contributionDues,
  members,
  paymentSubmissions,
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
    await db
      .delete(assistanceRequests)
      .where(eq(assistanceRequests.publicRequesterName, 'E2E XSS Safety Check'));

    if (process.env.E2E_OTHER_ATT_ID) {
      await db.delete(attachments).where(eq(attachments.id, process.env.E2E_OTHER_ATT_ID));
    }

    const testMembers = await db
      .select({ id: members.id })
      .from(members)
      .where(sql`${members.memberNumber} LIKE ${`E2E-%-${runTag}`}`);
    const testMemberIds = testMembers.map((m) => m.id);

    if (testMemberIds.length > 0) {
      await db
        .delete(paymentSubmissions)
        .where(inArray(paymentSubmissions.memberId, testMemberIds));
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
