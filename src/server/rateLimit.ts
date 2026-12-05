import dns from 'dns/promises';
import net from 'net';
import type express from 'express';
import { sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { rateLimitBuckets } from '../db/schema.ts';
import { checkRateLimit } from './crypto.ts';

let lastCleanupAt = 0;

/**
 * Extracts client IP via Express's trusted-proxy-aware `req.ip` (`trust proxy = 1`)
 * rather than reading the spoofable leftmost `X-Forwarded-For` header directly.
 */
export function getTrustedClientIp(req: Pick<express.Request, 'ip' | 'socket'>): string {
  const candidate = req.ip || req.socket?.remoteAddress || 'unknown';
  return String(candidate).trim() || 'unknown';
}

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

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleanIp = ip.replace(/^::ffff:/i, '').trim().toLowerCase();
  const kind = net.isIP(cleanIp);
  if (kind === 4) {
    const octets = cleanIp.split('.').map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (kind === 6) {
    if (cleanIp === '::' || cleanIp === '::1') return true;
    if (cleanIp.startsWith('fc') || cleanIp.startsWith('fd')) return true;
    if (cleanIp.startsWith('fe8') || cleanIp.startsWith('fe9') || cleanIp.startsWith('fea') || cleanIp.startsWith('feb')) {
      return true;
    }
    return false;
  }
  return true;
}

/**
 * Validates outbound webhook URLs (if configured) against private/link-local SSRF ranges.
 * Production, staging, and dev Cloud Run environments strictly require HTTPS.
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
  if (parsed.username || parsed.password) {
    return null;
  }
  const appEnv = (process.env.APP_ENV || '').trim().toLowerCase();
  const requireHttps =
    process.env.NODE_ENV === 'production' || appEnv === 'prod' || appEnv === 'stage' || appEnv === 'dev';
  if (requireHttps) {
    if (parsed.protocol !== 'https:') return null;
  } else if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host.endsWith('.internal') ||
    host.endsWith('.local') ||
    (net.isIP(host) !== 0 && isPrivateOrReservedIp(host))
  ) {
    return null;
  }
  return parsed;
}

export async function assertSafeWebhookDestination(parsed: URL): Promise<boolean> {
  const host = parsed.hostname.toLowerCase();
  if (net.isIP(host) !== 0) {
    return !isPrivateOrReservedIp(host);
  }
  try {
    const records = await dns.lookup(host, { all: true });
    if (!records || records.length === 0) return false;
    return records.every((rec) => !isPrivateOrReservedIp(rec.address));
  } catch {
    return false;
  }
}
