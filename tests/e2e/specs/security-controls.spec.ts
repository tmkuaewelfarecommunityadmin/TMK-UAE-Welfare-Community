import { expect, test } from '@playwright/test';

const ADMIN_USER = process.env.E2E_ADMIN_USERNAME || 'admin';
const ADMIN_PASS = process.env.E2E_ADMIN_PASSWORD || 'admin@54321';

test.describe('Security, RBAC, File Validation & Audit Trail API Spec', () => {
  test('enforces auth, rate limits, SSO gate, role/IDOR barriers, upload magic-bytes, and append-only audit logs', async ({
    page,
  }) => {
    const baseUrl = test.info().project.use.baseURL || 'http://localhost:3000';
    await page.goto(baseUrl);

    const results = await page.evaluate(
      async ({ user, pass }) => {
        const fakeUuid = '00000000-0000-4000-8000-000000000099';

        // 1. Unauthenticated access barriers (RBAC-001)
        const unauthChecks = await Promise.all([
          fetch('/api/members').then((r) => r.status),
          fetch('/api/treasury/overview').then((r) => r.status),
          fetch('/api/audit').then((r) => r.status),
          fetch(`/api/attachments/${fakeUuid}`).then((r) => r.status),
        ]);

        // 2. Tampered bearer token rejected (AUTH-002)
        const tamperedRes = await fetch('/api/auth/me', {
          headers: { Authorization: 'Bearer vwcf.dGFtcGVyZWQ.badsignature' },
        });

        // 3. Forgot-password non-enumeration & rate limit (AUTH-003 / SEC-004)
        const uniqueIdentifier = `nonexistent-${Date.now()}-${Math.random().toString(16).slice(2)}@example.invalid`;
        const forgotStatuses: number[] = [];
        let forgotBodyA = '';
        let forgotBodyB = '';
        for (let i = 0; i < 4; i++) {
          const r = await fetch('/api/auth/forgot-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ identifier: uniqueIdentifier }),
          });
          forgotStatuses.push(r.status);
          if (i === 0) forgotBodyA = (await r.json()).message;
        }
        const existingForgot = await fetch('/api/auth/forgot-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: `${user}-unknown-check` }),
        });
        forgotBodyB = (await existingForgot.json()).message;

        // 4. Spoofed PNG attachment + invalid currency + excessive INR rejected on /api/public/assistance (FILE-002 / SEC-008)
        const spoofedBase64 = btoa('<script>alert("xss")</script>');
        const spoofUploadRes = await fetch('/api/public/assistance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            publicRequesterName: 'Security Test',
            beneficiaryNameEn: 'Beneficiary Test',
            requestedAmount: 1000,
            currencyCode: 'INR',
            reason: 'Medical check',
            attachment: {
              fileName: 'evil.png',
              mimeType: 'image/png',
              fileDataBase64: spoofedBase64,
            },
          }),
        });

        const aedPublicRes = await fetch('/api/public/assistance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            publicRequesterName: 'Security Test',
            beneficiaryNameEn: 'Beneficiary Test',
            requestedAmount: 500,
            currencyCode: 'AED',
            reason: 'Test',
          }),
        });

        const overLimitPublicRes = await fetch('/api/public/assistance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            publicRequesterName: 'Security Test',
            beneficiaryNameEn: 'Beneficiary Test',
            requestedAmount: 25000,
            currencyCode: 'INR',
            reason: 'Test limit',
          }),
        });

        // 5. Authenticate via password login + verify X-Request-Id header
        const loginRes = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: user, password: pass, roles: ['superadmin_forged'] }),
        });
        const requestIdHeader = loginRes.headers.get('x-request-id');
        const loginJson = await loginRes.json();
        const token = loginJson.token as string;

        // 6. Password-authenticated user blocked from ALL privileged endpoints (RBAC-002)
        const ssoBlockedChecks = await Promise.all([
          fetch('/api/members', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ fullNameEn: 'Should Block' }),
          }),
          fetch(`/api/members/${fakeUuid}/roles`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ roles: ['admin'] }),
          }),
          fetch('/api/contributions/dues/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ month: '2026-12' }),
          }),
          fetch('/api/treasury/transactions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              transactionType: 'inflow',
              amount: 100,
              currencyCode: 'INR',
              description: 'Should block',
            }),
          }),
          fetch('/api/treasury/settlements/confirm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ month: '2026-12', exchangeRateInrPerAed: 22.5, bankReference: 'REF' }),
          }),
          fetch(`/api/assistance/${fakeUuid}/vote`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ decision: 'approved' }),
          }),
          fetch(`/api/assistance/${fakeUuid}/payout`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ payoutAmount: 100, currencyCode: 'INR', payoutReference: 'REF' }),
          }),
        ]);
        const ssoBlockedStatuses = await Promise.all(
          ssoBlockedChecks.map(async (r) => ({ status: r.status, code: (await r.json()).code }))
        );

        // 7. Audit endpoint & export create auditable records; DELETE/PATCH on audit return 404 (AUDIT-003 / AUDIT-004)
        const auditViewRes = await fetch('/api/audit?limit=5', {
          headers: { Authorization: `Bearer ${token}` },
        });
        const auditExportRes = await fetch('/api/audit/export', {
          headers: { Authorization: `Bearer ${token}` },
        });
        const auditCsv = await auditExportRes.text();
        const auditDeleteStatus = (
          await fetch(`/api/audit/${fakeUuid}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          })
        ).status;
        const auditPatchStatus = (
          await fetch(`/api/audit/${fakeUuid}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ reason: 'tamper' }),
          })
        ).status;

        // Fetch audit logs again to confirm view & export events were recorded
        const auditVerifyRes = await fetch('/api/audit?limit=10', {
          headers: { Authorization: `Bearer ${token}` },
        });
        const auditVerifyJson = await auditVerifyRes.json();

        // 8. Attachment not found returns 404 for valid nonexistent UUID (FILE-001)
        const missingAttStatus = (
          await fetch(`/api/attachments/${fakeUuid}`, {
            headers: { Authorization: `Bearer ${token}` },
          })
        ).status;

        return {
          unauthChecks,
          tamperedStatus: tamperedRes.status,
          forgotStatuses,
          forgotMessagesMatch: forgotBodyA === forgotBodyB,
          spoofUploadStatus: spoofUploadRes.status,
          aedPublicStatus: aedPublicRes.status,
          overLimitPublicStatus: overLimitPublicRes.status,
          loginStatus: loginRes.status,
          loginRoles: loginJson.user?.roles || [],
          requestIdHeader,
          ssoBlockedStatuses,
          auditViewStatus: auditViewRes.status,
          auditExportStatus: auditExportRes.status,
          auditCsvFirstLine: auditCsv.split('\n')[0] || '',
          auditDeleteStatus,
          auditPatchStatus,
          recentAuditActions: (auditVerifyJson.logs || []).map((l: any) => l.action),
          missingAttStatus,
        };
      },
      { user: ADMIN_USER, pass: ADMIN_PASS }
    );

    expect(results.unauthChecks).toEqual([401, 401, 401, 401]);
    expect(results.tamperedStatus).toBe(401);
    expect(results.forgotStatuses).toEqual([200, 200, 200, 429]);
    expect(results.forgotMessagesMatch).toBe(true);
    expect(results.spoofUploadStatus).toBe(400);
    expect(results.aedPublicStatus).toBe(400);
    expect(results.overLimitPublicStatus).toBe(400);
    expect(results.loginStatus).toBe(200);
    expect(results.loginRoles).not.toContain('superadmin_forged');
    expect(results.requestIdHeader).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    for (const check of results.ssoBlockedStatuses) {
      expect(check).toEqual({ status: 403, code: 'SSO_REQUIRED' });
    }
    expect(results.auditViewStatus).toBe(200);
    expect(results.auditExportStatus).toBe(200);
    expect(results.auditCsvFirstLine).toContain('Timestamp (UTC)');
    expect(results.auditDeleteStatus).toBe(404);
    expect(results.auditPatchStatus).toBe(404);
    expect(results.recentAuditActions).toContain('audit_report_exported');
    expect(results.recentAuditActions).toContain('audit_logs_viewed');
    expect(results.missingAttStatus).toBe(404);
  });
});
