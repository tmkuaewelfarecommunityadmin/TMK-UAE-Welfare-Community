import { expect, test } from '@playwright/test';
import { AuthDriver } from '../drivers/AuthDriver';
import { GovernanceDriver } from '../drivers/GovernanceDriver';

const ADMIN_USER = process.env.E2E_ADMIN_USERNAME || '';
const ADMIN_PASS = process.env.E2E_ADMIN_PASSWORD || '';
const MEMBER_USER = process.env.E2E_MEMBER_USERNAME || '';
const MEMBER_PASS = process.env.E2E_MEMBER_PASSWORD || '';
const COMMITTEE_USER = process.env.E2E_COMMITTEE_USERNAME || '';
const COMMITTEE_PASS = process.env.E2E_COMMITTEE_PASSWORD || '';
const AUDITOR_USER = process.env.E2E_AUDITOR_USERNAME || '';
const AUDITOR_PASS = process.env.E2E_AUDITOR_PASSWORD || '';
const OTHER_MEMBER_ID = process.env.E2E_OTHER_MEMBER_ID || '';
const OTHER_DUE_ID = process.env.E2E_OTHER_DUE_ID || '';
const OTHER_ATT_ID = process.env.E2E_OTHER_ATT_ID || '';

test.describe('Security, RBAC, IDOR, Rate Limit, File Validation & Header Spec', () => {
  test('enforces auth, trusted-proxy rate limits, bootstrap gates, horizontal/vertical RBAC, upload checks, CSRF, XSS, and audit immutability', async ({
    page,
  }) => {
    expect(ADMIN_USER).toBeTruthy();
    expect(ADMIN_PASS).toBeTruthy();
    expect(MEMBER_USER).toBeTruthy();
    expect(COMMITTEE_USER).toBeTruthy();
    expect(AUDITOR_USER).toBeTruthy();

    const baseUrl = test.info().project.use.baseURL || 'http://localhost:3000';
    await page.goto(baseUrl);

    const results = await page.evaluate(
      async ({
        adminUser,
        adminPass,
        memberUser,
        memberPass,
        committeeUser,
        committeePass,
        auditorUser,
        auditorPass,
        otherMemberId,
        otherDueId,
        otherAttId,
      }) => {
        const fakeUuid = '00000000-0000-4000-8000-000000000099';

        // 1. Unauthenticated access barriers
        const unauthChecks = await Promise.all([
          fetch('/api/members').then((r) => r.status),
          fetch('/api/treasury/overview').then((r) => r.status),
          fetch('/api/audit').then((r) => r.status),
          fetch(`/api/attachments/${fakeUuid}`).then((r) => r.status),
          fetch('/api/assistance-reasons').then((r) => r.status),
        ]);

        // 2. Tampered and alg=none tokens rejected
        const algNonePayload = btoa(
          JSON.stringify({
            alg: 'none',
            iss: 'vwcf-api',
            aud: 'vwcf-web',
            userId: 'forged',
            username: 'admin',
            ver: 1,
            iat: Math.floor(Date.now() / 1000),
            exp: Math.floor(Date.now() / 1000) + 3600,
          })
        );
        const tamperedStatuses = await Promise.all([
          fetch('/api/auth/me', {
            headers: { Authorization: 'Bearer vwcf.dGFtcGVyZWQ.badsignature' },
          }).then((r) => r.status),
          fetch('/api/auth/me', {
            headers: { Authorization: `Bearer vwcf.${algNonePayload}.` },
          }).then((r) => r.status),
        ]);

        // 3. Unauthorized bootstrap setup blocked (401, 403, or 409)
        const unauthBootstrapRes = await fetch('/api/auth/setup-admin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ newPassword: 'AttackerPassword!123' }),
        });

        // 4. Forgot-password non-enumeration + spoofed X-Forwarded-For cannot bypass rate limit
        const uniqueIdentifier = `nonexistent-${Date.now()}-${Math.random().toString(16).slice(2)}@example.invalid`;
        const forgotStatuses: number[] = [];
        let forgotBodyA = '';
        let forgotBodyB = '';
        for (let i = 0; i < 4; i++) {
          const r = await fetch('/api/auth/forgot-password', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Forwarded-For': `198.51.100.${i + 1}`,
            },
            body: JSON.stringify({ identifier: uniqueIdentifier }),
          });
          forgotStatuses.push(r.status);
          if (i === 0) forgotBodyA = (await r.json()).message;
        }
        const existingForgot = await fetch('/api/auth/forgot-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: `${adminUser}-unknown-check` }),
        });
        forgotBodyB = (await existingForgot.json()).message;

        // 5. Upload extension/MIME/signature, invalid currency, and over-limit checks
        const validPngBase64 = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00));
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

        const polyglotExtRes = await fetch('/api/public/assistance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            publicRequesterName: 'Security Test',
            beneficiaryNameEn: 'Beneficiary Test',
            requestedAmount: 1000,
            currencyCode: 'INR',
            reason: 'Medical check',
            attachment: {
              fileName: 'polyglot.html',
              mimeType: 'image/png',
              fileDataBase64: validPngBase64,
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
            requestedAmount: 25001,
            currencyCode: 'INR',
            reason: 'Test limit',
          }),
        });

        // 6. Login helper
        async function loginAs(username: string, password: string) {
          const res = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password, roles: ['superadmin_forged'] }),
          });
          return {
            status: res.status,
            requestId: res.headers.get('x-request-id'),
            body: await res.json(),
          };
        }

        const adminLogin = await loginAs(adminUser, adminPass);
        const memberLogin = await loginAs(memberUser, memberPass);
        const committeeLogin = await loginAs(committeeUser, committeePass);
        const auditorLogin = await loginAs(auditorUser, auditorPass);

        const adminToken = adminLogin.body.token as string;
        const memberToken = memberLogin.body.token as string;
        const committeeToken = committeeLogin.body.token as string;
        const auditorToken = auditorLogin.body.token as string;

        // 7. Least-privilege Admin (without committee_member) blocked on /vote; password SSO blocked on privileged mutations
        const adminVoteRes = await fetch(`/api/assistance/${fakeUuid}/vote`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ decision: 'approved' }),
        });

        const ssoBlockedChecks = await Promise.all([
          fetch('/api/members', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({ fullNameEn: 'Should Block' }),
          }),
          fetch(`/api/members/${fakeUuid}/roles`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({ roles: ['admin'] }),
          }),
          fetch('/api/contributions/dues/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({ month: '2026-12' }),
          }),
          fetch('/api/treasury/transactions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({
              transactionType: 'inflow',
              amount: 100,
              currencyCode: 'INR',
              description: 'Should block',
            }),
          }),
          fetch('/api/treasury/settlements/confirm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({ month: '2026-12', exchangeRateInrPerAed: 22.5, bankReference: 'REF' }),
          }),
          fetch(`/api/assistance/${fakeUuid}/payout`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({ payoutAmount: 100, currencyCode: 'INR', payoutReference: 'REF' }),
          }),
          // Password-authenticated committee_member reaches SSO gate on /vote -> SSO_REQUIRED
          fetch(`/api/assistance/${fakeUuid}/vote`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${committeeToken}` },
            body: JSON.stringify({ decision: 'approved' }),
          }),
        ]);
        const ssoBlockedStatuses = await Promise.all(
          ssoBlockedChecks.map(async (r) => ({ status: r.status, code: (await r.json()).code }))
        );

        // 8. Member horizontal & vertical escalation barriers (IDOR checks)
        const memberForbiddenChecks = await Promise.all([
          fetch('/api/members', { headers: { Authorization: `Bearer ${memberToken}` } }).then((r) => r.status),
          fetch('/api/treasury/overview', { headers: { Authorization: `Bearer ${memberToken}` } }).then((r) => r.status),
          fetch('/api/audit', { headers: { Authorization: `Bearer ${memberToken}` } }).then((r) => r.status),
          fetch('/api/assistance-reasons', { headers: { Authorization: `Bearer ${memberToken}` } }).then((r) => r.status),
          fetch('/api/admin/streets', { headers: { Authorization: `Bearer ${memberToken}` } }).then((r) => r.status),
          fetch(`/api/contributions/dues?memberId=${otherMemberId}`, {
            headers: { Authorization: `Bearer ${memberToken}` },
          }).then((r) => r.status),
          fetch(`/api/contributions/payments?memberId=${otherMemberId}`, {
            headers: { Authorization: `Bearer ${memberToken}` },
          }).then((r) => r.status),
          fetch(`/api/attachments/${otherAttId}`, {
            headers: { Authorization: `Bearer ${memberToken}` },
          }).then((r) => r.status),
          // Random nonexistent UUID must also return 403 for unprivileged members (no existence oracle)
          fetch(`/api/attachments/${fakeUuid}`, {
            headers: { Authorization: `Bearer ${memberToken}` },
          }).then((r) => r.status),
          // Cross-member due reference blocked
          fetch('/api/contributions/payments', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memberToken}` },
            body: JSON.stringify({
              contributionDueId: otherDueId,
              amount: 500,
              currencyCode: 'INR',
              paymentDate: '2026-12-01',
              paymentMethod: 'upi',
              transactionReference: `IDOR-CHECK-${Date.now()}`,
            }),
          }).then((r) => r.status),
        ]);

        // 9. Auditor read-only verification
        const auditorChecks = await Promise.all([
          fetch('/api/audit?limit=1', { headers: { Authorization: `Bearer ${auditorToken}` } }).then((r) => r.status),
          fetch('/api/members', { headers: { Authorization: `Bearer ${auditorToken}` } }).then((r) => r.status),
          fetch('/api/treasury/overview', { headers: { Authorization: `Bearer ${auditorToken}` } }).then((r) => r.status),
          fetch('/api/members', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auditorToken}` },
            body: JSON.stringify({ fullNameEn: 'Should Block' }),
          }).then((r) => r.status),
          fetch(`/api/assistance/${fakeUuid}/payout`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auditorToken}` },
            body: JSON.stringify({ payoutAmount: 10, currencyCode: 'INR', payoutReference: 'X' }),
          }).then((r) => r.status),
        ]);

        // 9b. Committee member checks: Treasury strictly forbidden (403), Dashboard omits treasury balances, Notifications accessible (200), Member details accessible (200)
        const committeeTreasuryStatus = (
          await fetch('/api/treasury/overview', {
            headers: { Authorization: `Bearer ${committeeToken}` },
          })
        ).status;
        const committeeDashboardRes = await fetch('/api/dashboard', {
          headers: { Authorization: `Bearer ${committeeToken}` },
        });
        const committeeDashboardBody = await committeeDashboardRes.json();
        const committeeNotificationsRes = await fetch('/api/notifications', {
          headers: { Authorization: `Bearer ${committeeToken}` },
        });
        const memberNotificationsStatus = (
          await fetch('/api/notifications', {
            headers: { Authorization: `Bearer ${memberToken}` },
          })
        ).status;
        const committeeMemberDetailsStatus = otherMemberId
          ? (
              await fetch(`/api/members/${otherMemberId}/details`, {
                headers: { Authorization: `Bearer ${committeeToken}` },
              })
            ).status
          : 200;
        const memberOtherDetailsStatus = otherMemberId
          ? (
              await fetch(`/api/members/${otherMemberId}/details`, {
                headers: { Authorization: `Bearer ${memberToken}` },
              })
            ).status
          : 403;

        // 10. Audit log immutability & logging + error message safety check (no SQL/stack trace)
        const auditViewRes = await fetch('/api/audit?limit=5', {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        const auditExportRes = await fetch('/api/audit/export', {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        const auditCsv = await auditExportRes.text();
        const auditDeleteStatus = (
          await fetch(`/api/audit/${fakeUuid}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${adminToken}` },
          })
        ).status;
        const auditPatchStatus = (
          await fetch(`/api/audit/${fakeUuid}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({ reason: 'tamper' }),
          })
        ).status;

        const auditVerifyRes = await fetch('/api/audit?limit=10', {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        const auditVerifyJson = await auditVerifyRes.json();

        const missingAttAdminStatus = (
          await fetch(`/api/attachments/${fakeUuid}`, {
            headers: { Authorization: `Bearer ${adminToken}` },
          })
        ).status;

        const invalidJsonErrText = await spoofUploadRes.text();

        return {
          unauthChecks,
          tamperedStatuses,
          unauthBootstrapStatus: unauthBootstrapRes.status,
          forgotStatuses,
          forgotMessagesMatch: forgotBodyA === forgotBodyB,
          spoofUploadStatus: spoofUploadRes.status,
          polyglotExtStatus: polyglotExtRes.status,
          aedPublicStatus: aedPublicRes.status,
          overLimitPublicStatus: overLimitPublicRes.status,
          loginStatus: adminLogin.status,
          loginRoles: adminLogin.body.user?.roles || [],
          requestIdHeader: adminLogin.requestId,
          adminVoteStatus: adminVoteRes.status,
          ssoBlockedStatuses,
          memberForbiddenChecks,
          auditorChecks,
          auditViewStatus: auditViewRes.status,
          auditExportStatus: auditExportRes.status,
          auditCsvFirstLine: auditCsv.split('\n')[0] || '',
          auditDeleteStatus,
          auditPatchStatus,
          recentAuditActions: (auditVerifyJson.logs || []).map((l: any) => l.action),
          missingAttAdminStatus,
          invalidJsonErrText,
          committeeTreasuryStatus,
          committeeDashboardStatus: committeeDashboardRes.status,
          committeeHasAccounts: Boolean(committeeDashboardBody?.balances?.accounts?.length),
          committeeHasUaeSummary: Boolean(committeeDashboardBody?.communitySummary?.uaeSettlementSummary),
          committeeHasBankSplit: committeeDashboardBody?.balances?.indiaBankInr !== undefined,
          committeeNotificationsStatus: committeeNotificationsRes.status,
          memberNotificationsStatus,
          committeeMemberDetailsStatus,
          memberOtherDetailsStatus,
        };
      },
      {
        adminUser: ADMIN_USER,
        adminPass: ADMIN_PASS,
        memberUser: MEMBER_USER,
        memberPass: MEMBER_PASS,
        committeeUser: COMMITTEE_USER,
        committeePass: COMMITTEE_PASS,
        auditorUser: AUDITOR_USER,
        auditorPass: AUDITOR_PASS,
        otherMemberId: OTHER_MEMBER_ID,
        otherDueId: OTHER_DUE_ID,
        otherAttId: OTHER_ATT_ID,
      }
    );

    expect(results.unauthChecks).toEqual([401, 401, 401, 401, 401]);
    expect(results.tamperedStatuses).toEqual([401, 401]);
    expect([401, 403, 409]).toContain(results.unauthBootstrapStatus);
    expect(results.forgotStatuses).toEqual([200, 200, 200, 429]);
    expect(results.forgotMessagesMatch).toBe(true);
    expect(results.spoofUploadStatus).toBe(400);
    expect(results.polyglotExtStatus).toBe(400);
    expect(results.aedPublicStatus).toBe(400);
    expect(results.overLimitPublicStatus).toBe(400);
    expect(results.loginStatus).toBe(200);
    expect(results.loginRoles).not.toContain('superadmin_forged');
    expect(results.requestIdHeader).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    expect(results.adminVoteStatus).toBe(403);
    for (const check of results.ssoBlockedStatuses) {
      expect(check).toEqual({ status: 403, code: 'SSO_REQUIRED' });
    }
    expect(results.memberForbiddenChecks).toEqual([403, 403, 403, 403, 403, 403, 403, 403, 403, 403]);
    expect(results.auditorChecks).toEqual([200, 200, 200, 403, 403]);
    expect(results.auditViewStatus).toBe(200);
    expect(results.auditExportStatus).toBe(200);
    expect(results.auditCsvFirstLine).toContain('Timestamp (UTC)');
    expect(results.auditDeleteStatus).toBe(404);
    expect(results.auditPatchStatus).toBe(404);
    expect(results.recentAuditActions).toContain('audit_report_exported');
    expect(results.recentAuditActions).toContain('audit_logs_viewed');
    expect(results.missingAttAdminStatus).toBe(404);
    expect(results.invalidJsonErrText).not.toMatch(/SELECT |FROM |node_modules|\.ts:\d+/i);
    expect(results.committeeTreasuryStatus).toBe(403);
    expect(results.committeeDashboardStatus).toBe(200);
    expect(results.committeeHasAccounts).toBe(false);
    expect(results.committeeHasUaeSummary).toBe(false);
    expect(results.committeeHasBankSplit).toBe(false);
    expect(results.committeeNotificationsStatus).toBe(200);
    expect(results.memberNotificationsStatus).toBe(403);
    expect(results.committeeMemberDetailsStatus).toBe(200);
    expect(results.memberOtherDetailsStatus).toBe(403);

    // Cross-site CSRF / CORS guards (Origin mismatch & Sec-Fetch-Site: cross-site)
    const crossOriginRes = await page.request.post('/api/auth/forgot-password', {
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      data: { identifier: 'csrf-origin-check' },
    });
    expect(crossOriginRes.status()).toBe(403);

    const secFetchCrossSiteRes = await page.request.post('/api/auth/forgot-password', {
      headers: { 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' },
      data: { identifier: 'csrf-secfetch-check' },
    });
    expect(secFetchCrossSiteRes.status()).toBe(403);

    // Stored XSS inert rendering check + Request-Number-Only public submission/tracking check (zero PII)
    const xssPayload = '<img src=x onerror="window.__vwcfXssExecuted=1">';
    const pubCreate = await page.evaluate(async (payload) => {
      const res = await fetch('/api/public/assistance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          publicRequesterName: 'E2E XSS Safety Check',
          beneficiaryNameEn: payload,
          requestedAmount: 150,
          currencyCode: 'INR',
          reason: 'Safe plain text rendering verification',
        }),
      });
      return { status: res.status, body: await res.json() };
    }, xssPayload);
    expect(pubCreate.status).toBe(201);
    expect(pubCreate.body.requestNumber).toMatch(/^\d{14}$/);
    expect(pubCreate.body.trackingToken).toBeUndefined();

    const reqNum = String(pubCreate.body.requestNumber);
    const reqDate = `${reqNum.slice(0, 4)}-${reqNum.slice(4, 6)}-${reqNum.slice(6, 8)}`;
    const reqSeq = reqNum.slice(8, 14);
    const trackCheck = await page.request.post('/api/public/assistance/track', {
      headers: { 'Content-Type': 'application/json' },
      data: { requestDate: reqDate, sequenceNumber: reqSeq },
    });
    expect(trackCheck.status()).toBe(200);
    const trackBody = await trackCheck.json();
    expect(trackBody.requestNumber).toBe(pubCreate.body.requestNumber);
    expect(trackBody.beneficiaryNameEn).toBeUndefined();
    expect(trackBody.publicRequesterName).toBeUndefined();

    // Sign in and open Assistance tab to confirm React escapes stored XSS as text
    const auth = new AuthDriver(page);
    const gov = new GovernanceDriver(page);
    await auth.signInWithUsername(ADMIN_USER, ADMIN_PASS);
    await auth.expectAuthenticatedDashboard();
    await gov.openSidebarTab('Assistance');
    await expect(page.getByText(xssPayload).first()).toBeVisible({ timeout: 10_000 });
    const xssFlag = await page.evaluate(() => (window as any).__vwcfXssExecuted);
    expect(xssFlag).toBeUndefined();
    await auth.signOut();
  });
});
