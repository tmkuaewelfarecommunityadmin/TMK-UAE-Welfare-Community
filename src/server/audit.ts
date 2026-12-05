import { AsyncLocalStorage } from 'async_hooks';
import crypto from 'crypto';
import { auditLogs } from '../db/schema.ts';
import type { db as DbType } from '../db/index.ts';

type DbExecutor = typeof DbType | Parameters<Parameters<typeof DbType.transaction>[0]>[0];

const correlationStorage = new AsyncLocalStorage<string>();

export function runWithCorrelationId<T>(correlationId: string, fn: () => T): T {
  return correlationStorage.run(correlationId, fn);
}

export function getActiveCorrelationId(): string | undefined {
  return correlationStorage.getStore();
}

const SENSITIVE_KEYS = new Set([
  'password',
  'currentPassword',
  'newPassword',
  'passwordHash',
  'password_hash',
  'resetToken',
  'resetTokenHash',
  'reset_token_hash',
  'token',
  'idToken',
  'authorization',
  'cookie',
  'secret',
  'sessionSecret',
  'publicTrackingToken',
  'publicTrackingTokenHash',
  'fileDataBase64',
]);

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEYS.has(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactValue(v);
    }
  }
  return out;
}

export function redactAuditPayload(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return redactValue(value) as Record<string, unknown>;
}

export interface AuditInput {
  actorUserId?: string | null;
  actorMemberId?: string | null;
  actorUsername?: string | null;
  actorRoleCodes: string[];
  entityType: string;
  entityId: string;
  fundTransactionId?: string | null;
  action: string;
  oldValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
  reason?: string | null;
  correlationId?: string;
}

export async function recordAudit(executor: DbExecutor, input: AuditInput): Promise<void> {
  await executor.insert(auditLogs).values({
    actorUserId: input.actorUserId ?? null,
    actorMemberId: input.actorMemberId ?? null,
    actorUsername: input.actorUsername ?? null,
    actorRoleCodes: input.actorRoleCodes.length > 0 ? input.actorRoleCodes : ['public'],
    entityType: input.entityType,
    entityId: input.entityId,
    fundTransactionId: input.fundTransactionId ?? null,
    action: input.action,
    oldValues: redactAuditPayload(input.oldValues),
    newValues: redactAuditPayload(input.newValues),
    reason: input.reason ?? null,
    correlationId: input.correlationId ?? getActiveCorrelationId() ?? crypto.randomUUID(),
  });
}
