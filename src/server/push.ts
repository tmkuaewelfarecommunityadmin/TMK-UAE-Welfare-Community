import { createRequire } from 'module';
import type webpushTypes from 'web-push';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { pushConfig, pushSubscriptions } from '../db/schema.ts';

const require = createRequire(import.meta.url);
const webpush = require('web-push') as typeof webpushTypes;

interface VapidKeySet {
  publicKey: string;
  privateKey: string;
  subject: string;
}

let cachedVapid: VapidKeySet | null = null;
let loadingVapidPromise: Promise<VapidKeySet> | null = null;

function resolveEnvVapid(): VapidKeySet | null {
  const publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = (process.env.VAPID_SUBJECT || 'mailto:noreply@example.invalid').trim();
  if (publicKey && privateKey) {
    return { publicKey, privateKey, subject };
  }
  return null;
}

export async function getVapidKeySet(): Promise<VapidKeySet> {
  const fromEnv = resolveEnvVapid();
  if (fromEnv) return fromEnv;
  if (cachedVapid) return cachedVapid;
  if (loadingVapidPromise) return loadingVapidPromise;

  loadingVapidPromise = (async () => {
    try {
      const [existing] = await db
        .select()
        .from(pushConfig)
        .where(eq(pushConfig.id, 'default'))
        .limit(1);
      if (existing) {
        cachedVapid = {
          publicKey: existing.publicKey,
          privateKey: existing.privateKey,
          subject: existing.subject,
        };
        return cachedVapid;
      }

      const generated = webpush.generateVAPIDKeys();
      const subject = (process.env.VAPID_SUBJECT || 'mailto:noreply@example.invalid').trim();
      await db
        .insert(pushConfig)
        .values({
          id: 'default',
          publicKey: generated.publicKey,
          privateKey: generated.privateKey,
          subject,
        })
        .onConflictDoNothing({ target: pushConfig.id });

      const [stored] = await db
        .select()
        .from(pushConfig)
        .where(eq(pushConfig.id, 'default'))
        .limit(1);

      cachedVapid = stored
        ? {
            publicKey: stored.publicKey,
            privateKey: stored.privateKey,
            subject: stored.subject,
          }
        : {
            publicKey: generated.publicKey,
            privateKey: generated.privateKey,
            subject,
          };
      return cachedVapid;
    } finally {
      loadingVapidPromise = null;
    }
  })();

  return loadingVapidPromise;
}

export async function getPublicVapidKey(): Promise<string> {
  const keys = await getVapidKeySet();
  return keys.publicKey;
}

export function validatePushSubscriptionPayload(raw: unknown): {
  endpoint: string;
  p256dh: string;
  auth: string;
} | null {
  if (!raw || typeof raw !== 'object') return null;
  const sub = raw as Record<string, unknown>;
  const endpoint = typeof sub.endpoint === 'string' ? sub.endpoint.trim() : '';
  const keys = sub.keys && typeof sub.keys === 'object' ? (sub.keys as Record<string, unknown>) : null;
  const p256dh = keys && typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = keys && typeof keys.auth === 'string' ? keys.auth.trim() : '';

  if (
    !endpoint ||
    endpoint.length > 2048 ||
    !p256dh ||
    !auth ||
    p256dh.length < 16 ||
    auth.length < 8 ||
    p256dh.length > 512 ||
    auth.length > 256
  ) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return null;
  }

  if (parsed.username || parsed.password) {
    return null;
  }

  const isLocalDev =
    process.env.NODE_ENV !== 'production' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  if (parsed.protocol !== 'https:' && !isLocalDev) {
    return null;
  }

  return { endpoint: parsed.toString(), p256dh, auth };
}

export interface WebPushMessagePayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  entityType?: string;
  entityId?: string;
}

export async function sendWebPushToUsers(
  userIds: string[],
  payload: WebPushMessagePayload
): Promise<{ sent: number; failed: number }> {
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  if (uniqueIds.length === 0) return { sent: 0, failed: 0 };

  try {
    const subs = await db
      .select()
      .from(pushSubscriptions)
      .where(inArray(pushSubscriptions.userId, uniqueIds));

    if (subs.length === 0) {
      return { sent: 0, failed: 0 };
    }

    const vapid = await getVapidKeySet();
    webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);

    const bodyJson = JSON.stringify(payload);
    let sent = 0;
    let failed = 0;
    const staleEndpoints: string[] = [];

    await Promise.allSettled(
      subs.map(async (sub) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: {
                p256dh: sub.p256dh,
                auth: sub.auth,
              },
            },
            bodyJson,
            { TTL: 86400 }
          );
          sent++;
        } catch (err: any) {
          failed++;
          const status = err?.statusCode;
          if (status === 404 || status === 410) {
            staleEndpoints.push(sub.endpoint);
          }
        }
      })
    );

    if (staleEndpoints.length > 0) {
      await db
        .delete(pushSubscriptions)
        .where(inArray(pushSubscriptions.endpoint, staleEndpoints))
        .catch(() => {});
    }

    return { sent, failed };
  } catch (err) {
    console.error('Web Push delivery error:', err);
    return { sent: 0, failed: 0 };
  }
}
