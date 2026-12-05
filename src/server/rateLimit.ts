import { sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { rateLimitBuckets } from '../db/schema.ts';
import { checkRateLimit } from './crypto.ts';

let lastCleanupAt = 0;

/**
 * Shared PostgreSQL-backed fixed/sliding-window rate limiter safe across
 * multiple Cloud Run instances. Falls back to bounded in-memory limiter if DB
 * table has not been pushed yet.
 */
export async function checkDistributedRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): Promise<boolean> {
  const safeKey = key.slice(0, 200);
  const now = new Date();
  const windowCutoff = new Date(now.getTime() - windowMs);

  try {
    const result = await db
      .insert(rateLimitBuckets)
      .values({
        bucketKey: safeKey,
        windowStart: now,
        hitCount: 1,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: rateLimitBuckets.bucketKey,
        set: {
          windowStart: sql`CASE WHEN ${rateLimitBuckets.windowStart} <= ${windowCutoff} THEN ${now} ELSE ${rateLimitBuckets.windowStart} END`,
          hitCount: sql`CASE WHEN ${rateLimitBuckets.windowStart} <= ${windowCutoff} THEN 1 ELSE ${rateLimitBuckets.hitCount} + 1 END`,
          updatedAt: now,
        },
      })
      .returning({
        hitCount: rateLimitBuckets.hitCount,
      });

    // Opportunistic periodic cleanup of stale buckets (> 24h old)
    if (now.getTime() - lastCleanupAt > 10 * 60_000) {
      lastCleanupAt = now.getTime();
      const staleCutoff = new Date(now.getTime() - 24 * 60 * 60_000);
      void db
        .delete(rateLimitBuckets)
        .where(sql`${rateLimitBuckets.updatedAt} < ${staleCutoff}`)
        .catch(() => {});
    }

    const hitCount = result[0]?.hitCount ?? 1;
    return hitCount <= maxRequests;
  } catch (error) {
    console.warn('Distributed rate limiter falling back to memory limiter:', error);
    return checkRateLimit(safeKey, maxRequests, windowMs);
  }
}

/**
 * Validates outbound webhook URLs (if configured) against private/link-local SSRF ranges.
 */
export function validateSafeOutboundWebhookUrl(rawUrl: string): URL | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host === '169.254.169.254' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    host.endsWith('.internal') ||
    host.endsWith('.local')
  ) {
    return null;
  }
  return parsed;
}
