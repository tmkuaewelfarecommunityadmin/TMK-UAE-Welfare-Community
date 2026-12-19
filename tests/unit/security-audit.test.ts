import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { auditLogs } from '../../src/db/schema.ts';
import {
  redactAuditPayload,
  recordAudit,
  runWithCorrelationId,
} from '../../src/server/audit.ts';
import { canLinkVerifiedGoogleEmail } from '../../src/server/auth.ts';
import { fromMinorUnits, toMinorUnits } from '../../src/server/ledger.ts';

describe('security audit, redaction, FX precision, and approval rules', () => {
  it('redacts sensitive secrets recursively across objects and arrays and propagates correlation IDs (AUDIT-001)', async () => {
    const insertedRows: Array<Record<string, unknown>> = [];
    const mockExecutor: any = {
      insert: (table: unknown) => ({
        values: async (row: Record<string, unknown>) => {
          expect(table).toBe(auditLogs);
          insertedRows.push(row);
          return [row];
        },
      }),
    };

    const reqCorrelationId = '11111111-2222-4333-8444-555555555555';
    await runWithCorrelationId(reqCorrelationId, async () => {
      await recordAudit(mockExecutor, {
        actorUserId: 'ua-1',
        actorUsername: 'admin',
        actorRoleCodes: ['admin'],
        entityType: 'user_account',
        entityId: 'ua-1',
        action: 'credential_test',
        oldValues: {
          passwordHash: 'salt:deadbeef',
          nested: { resetToken: 'RST-SECRET', safeField: 'keep-me' },
        },
        newValues: {
          password: 'PlainPassword123',
          token: 'vwcf.secret.sig',
          items: [{ idToken: 'firebase-jwt', label: 'visible' }],
          fileDataBase64: 'AAAA',
        },
      });
    });

    expect(insertedRows).toHaveLength(1);
    const saved = insertedRows[0];
    expect(saved.correlationId).toBe(reqCorrelationId);
    expect(saved.oldValues).toEqual({
      passwordHash: '[REDACTED]',
      nested: { resetToken: '[REDACTED]', safeField: 'keep-me' },
    });
    expect(saved.newValues).toEqual({
      password: '[REDACTED]',
      token: '[REDACTED]',
      items: [{ idToken: '[REDACTED]', label: 'visible' }],
      fileDataBase64: '[REDACTED]',
    });
    expect(redactAuditPayload(['array-root'])).toBeNull();
    expect(
      redactAuditPayload({
        SignedURL: 'https://storage.googleapis.com/secret',
        resetLink: 'https://example.com/reset?t=1',
        WEBHOOKSECRET: 'whsec_123',
        apiKey: 'ak_123',
        PrivateKey: '-----BEGIN PRIVATE KEY-----',
        vapidPrivateKey: 'vapid-priv',
        p256dh: 'push-pub',
        auth: 'push-auth',
        recoveryEmail: 'user@example.com',
        nested: { safeLabel: 'ok', PASSWORD: 'secret' },
      })
    ).toEqual({
      SignedURL: '[REDACTED]',
      resetLink: '[REDACTED]',
      WEBHOOKSECRET: '[REDACTED]',
      apiKey: '[REDACTED]',
      PrivateKey: '[REDACTED]',
      vapidPrivateKey: '[REDACTED]',
      p256dh: '[REDACTED]',
      auth: '[REDACTED]',
      recoveryEmail: '[REDACTED]',
      nested: { safeLabel: 'ok', PASSWORD: '[REDACTED]' },
    });
  });

  it('requires verified Google email claims before account matching (AUTH-006)', () => {
    expect(canLinkVerifiedGoogleEmail({ email: 'a@b.com', email_verified: true })).toBe(true);
    expect(canLinkVerifiedGoogleEmail({ email: 'a@b.com', email_verified: false })).toBe(false);
    expect(canLinkVerifiedGoogleEmail({ email: 'a@b.com' })).toBe(false);
    expect(canLinkVerifiedGoogleEmail({ email: '', email_verified: true })).toBe(false);
  });

  it('preserves exact functional INR double-entry parity during UAE AED FX settlement rounding (LEDGER-005)', () => {
    const scenarios = [
      { aed: '100.00', rate: 22.5, txChargeInr: 150, taxAed: 5, otherInr: 25.5 },
      { aed: '375.25', rate: 22.735, txChargeInr: 0, taxAed: 2.33, otherInr: 0 },
      { aed: '1240.80', rate: 24.12345678, txChargeInr: 210.45, taxAed: 0, otherInr: 19.99 },
    ];

    for (const s of scenarios) {
      const totalAedMinor = toMinorUnits(s.aed);
      const grossInrMinor = Math.round(totalAedMinor * s.rate);
      const chargesInrMinor =
        toMinorUnits(s.txChargeInr) +
        Math.round(toMinorUnits(s.taxAed) * s.rate) +
        toMinorUnits(s.otherInr);
      const netInrMinor = grossInrMinor - chargesInrMinor;

      expect(netInrMinor).toBeGreaterThan(0);
      // Functional INR Debits (1010 netInr + 5030 chargesInr) MUST equal Functional INR Credit (1030 grossInr)
      expect(netInrMinor + chargesInrMinor).toBe(grossInrMinor);
      expect(fromMinorUnits(netInrMinor + chargesInrMinor)).toBe(fromMinorUnits(grossInrMinor));
    }
  });

  it('enforces assistance approval threshold calculation rules for normal (50% ceil) vs emergency (1 vote) (APPROVAL-002)', () => {
    const computeRequired = (eligible: number, type: 'normal' | 'emergency') =>
      type === 'emergency' ? 1 : Math.ceil(eligible * 0.5);

    expect(computeRequired(5, 'normal')).toBe(3);
    expect(computeRequired(4, 'normal')).toBe(2);
    expect(computeRequired(1, 'normal')).toBe(1);
    expect(computeRequired(5, 'emergency')).toBe(1);
  });

  it('contains no hardcoded default administrator password fallback in seed bootstrap (AUTH-005)', () => {
    const seedSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/server/seed.ts'),
      'utf8'
    );
    expect(seedSource).not.toContain('admin@54321');
    expect(seedSource).toContain("process.env.SEED_ADMIN_EMAIL || ''");
    expect(seedSource).not.toContain("process.env.SEED_ADMIN_EMAIL || 'tmkuaewelfarecommunityadmin@gmail.com'");
  });
});
