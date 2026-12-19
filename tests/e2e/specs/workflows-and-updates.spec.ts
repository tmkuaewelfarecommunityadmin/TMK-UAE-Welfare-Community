import 'dotenv/config';
import crypto from 'crypto';
import { expect, test } from '@playwright/test';
import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../../src/db/index.ts';
import {
  approvalEligibleMembers,
  approvalRounds,
  assistanceApprovals,
  assistanceRequests,
  attachments,
  memberRoles,
  members,
  rateLimitBuckets,
  roles,
  siteSettings,
  userAccounts,
} from '../../../src/db/schema.ts';
import { hashPassword } from '../../../src/server/crypto.ts';
import { AuthDriver } from '../drivers/AuthDriver';
import { GovernanceDriver } from '../drivers/GovernanceDriver';
import { LandingDriver } from '../drivers/LandingDriver';

const ADMIN_USER = process.env.E2E_ADMIN_USERNAME || '';
const ADMIN_PASS = process.env.E2E_ADMIN_PASSWORD || '';
const MEMBER_USER = process.env.E2E_MEMBER_USERNAME || '';
const MEMBER_PASS = process.env.E2E_MEMBER_PASSWORD || '';
const COMMITTEE_USER = process.env.E2E_COMMITTEE_USERNAME || '';
const COMMITTEE_PASS = process.env.E2E_COMMITTEE_PASSWORD || '';
const COMMITTEE_MEMBER_ID = process.env.E2E_COMMITTEE_MEMBER_ID || '';
const TREASURER_USER = process.env.E2E_TREASURER_USERNAME || '';
const TREASURER_PASS = process.env.E2E_TREASURER_PASSWORD || '';
const NON_CONTRIB_USER = process.env.E2E_NON_CONTRIB_USERNAME || '';
const NON_CONTRIB_PASS = process.env.E2E_NON_CONTRIB_PASSWORD || '';
const OTHER_MEMBER_ID = process.env.E2E_OTHER_MEMBER_ID || '';

test.describe('Workflows, Non-Contributor, Recipient Handover, Priority Alerts & RBAC Updates', () => {
  test('public assistance routes to dedicated confirmation view hiding the form cleanly', async ({
    page,
  }) => {
    const landing = new LandingDriver(page);

    let capturedPublicPayload: any = null;
    await page.route('**/api/public/assistance', async (route) => {
      if (route.request().method() === 'POST') {
        capturedPublicPayload = route.request().postDataJSON();
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            requestNumber: '20261212000001',
            status: 'pending_approval',
          }),
        });
      } else {
        await route.continue();
      }
    });

    await landing.goto();
    await landing.openAssistanceTab();

    await page.locator('form input[type="text"]').first().fill('Public Tester');
    // Single mandatory Beneficiary Name field (no EN/TA split)
    await expect(page.getByText(/Beneficiary Name \*/)).toBeVisible();
    await expect(page.getByText(/Beneficiary Name \(Tamil\)/i)).toHaveCount(0);
    await page.locator('form input[type="text"]').nth(2).fill('Beneficiary Confirmation');
    // Amount equal to admin-defined 25000 INR limit is accepted (<= limit)
    await page.locator('form input[type="number"]').fill('25000');
    const streetSelect = page.getByTestId('public-street-select');
    await expect(streetSelect).toBeVisible();
    await streetSelect.selectOption('__other__');
    await page.getByTestId('public-street-other-input').fill('Custom Test Lane');
    const reasonSelect = page.locator('form select[required]');
    const firstValidReason = await reasonSelect.locator('option').nth(1).getAttribute('value');
    if (firstValidReason) {
      await reasonSelect.selectOption(firstValidReason);
    }

    await page.locator('form button[type="submit"]').click();

    await expect(page.getByTestId('public-assistance-confirmation')).toBeVisible();
    await expect(page.getByTestId('public-receipt-number')).toHaveText('20261212000001');
    expect(capturedPublicPayload?.requestType).toBe('normal');
    expect(capturedPublicPayload?.requestedAmount).toBe(25000);
    // Submission form must be hidden while confirmation view is displayed
    await expect(page.locator('form input[type="number"]')).toHaveCount(0);

    // Transition to Request Tracker with prefilled date and 6-digit sequence number
    await page.getByRole('button', { name: /Check Status in Request Tracker/i }).click();
    await expect(page.getByTestId('track-date-input')).toHaveValue('2026-12-12');
    await expect(page.getByTestId('track-sequence-input')).toHaveValue('000001');
    await expect(page.getByTestId('track-composed-preview')).toHaveText('20261212000001');

    // Returning to Assistance Request and clicking Submit Another Request restores clean form
    await landing.openAssistanceTab();
    await expect(page.getByTestId('public-assistance-confirmation')).toBeVisible();
    await page.getByRole('button', { name: /Submit Another Request/i }).click();
    await expect(page.locator('form input[type="number"]')).toBeVisible();
  });

  test('non-contributor members skip expected amount UI, member details dues, and dashboard dues analytics', async ({
    page,
  }) => {
    expect(ADMIN_USER).toBeTruthy();
    expect(NON_CONTRIB_USER).toBeTruthy();

    const auth = new AuthDriver(page);
    const gov = new GovernanceDriver(page);

    await auth.signInWithUsername(ADMIN_USER, ADMIN_PASS);
    await auth.expectAuthenticatedDashboard();
    await gov.openSidebarTab('Members & Roles');

    const nonContribRow = page.locator('tr', { hasText: 'E2E Non Contributor' });
    await expect(nonContribRow).toBeVisible({ timeout: 10_000 });
    await expect(nonContribRow.getByText(/Non-Contributor/i)).toBeVisible();

    await nonContribRow.getByRole('button', { name: 'E2E Non Contributor' }).click();
    await expect(
      page.getByText(/Non-Contributor member — excluded from monthly dues/i)
    ).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).click();

    await auth.signOut();

    // Sign in as the non-contributor user and verify dashboard omits expected dues card & API flags isNonContributor
    await auth.signInWithUsername(NON_CONTRIB_USER, NON_CONTRIB_PASS);
    await auth.expectAuthenticatedDashboard();
    await expect(page.getByText(/Your Expected Contribution & Dues/i)).toHaveCount(0);

    const dashFlag = await page.evaluate(
      async ({ user, pass }) => {
        const login = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: user, password: pass }),
        });
        const { token } = await login.json();
        const dash = await fetch('/api/dashboard', {
          headers: { Authorization: `Bearer ${token}` },
        });
        const body = await dash.json();
        return {
          status: dash.status,
          isNonContributor: body?.ownSummary?.isNonContributor,
          recentDuesCount: body?.ownSummary?.recentDues?.length ?? -1,
        };
      },
      { user: NON_CONTRIB_USER, pass: NON_CONTRIB_PASS }
    );
    expect(dashFlag).toEqual({ status: 200, isNonContributor: true, recentDuesCount: 0 });
    await auth.signOut();
  });

  test('member self-payment handover lists committee & treasurers plus Other Member, notifies committee member, and prioritizes unread assistance alerts', async ({
    page,
  }) => {
    expect(MEMBER_USER).toBeTruthy();
    expect(COMMITTEE_USER).toBeTruthy();
    expect(COMMITTEE_MEMBER_ID).toBeTruthy();
    expect(OTHER_MEMBER_ID).toBeTruthy();

    const auth = new AuthDriver(page);
    const gov = new GovernanceDriver(page);

    await auth.signInWithUsername(MEMBER_USER, MEMBER_PASS);
    await auth.expectAuthenticatedDashboard();

    // 1. Open Contributions -> Submit Contribution -> inspect recipient dropdown
    await gov.openSidebarTab('Contributions');
    await page.getByRole('button', { name: 'Submit Contribution' }).click();

    const paidToSelect = page.getByTestId('paid-to-select');
    await expect(paidToSelect).toBeVisible();
    await expect(paidToSelect.locator(`option[value="${COMMITTEE_MEMBER_ID}"]`)).toHaveCount(1);
    await expect(paidToSelect.getByText(/E2E Treasurer User/i)).toHaveCount(1);

    // Selecting Other Member reveals full member directory select
    await paidToSelect.selectOption('__other__');
    const otherSelect = page.getByTestId('other-member-select');
    await expect(otherSelect).toBeVisible();
    await expect(otherSelect.locator(`option[value="${OTHER_MEMBER_ID}"]`)).toHaveCount(1);

    // Switch back to Committee Voter to trigger handover notification
    await paidToSelect.selectOption(COMMITTEE_MEMBER_ID);
    const paymentRef = `HANDOVER-${Date.now()}`;
    await page.locator('form input[type="number"]').fill('500');
    await page.locator('input[placeholder*="UTR / Bank Ref"]').fill(paymentRef);
    await page.locator('form button[type="submit"]').click();

    await expect(page.getByText(/Payment submitted as Pending Verification/i)).toBeVisible({
      timeout: 10_000,
    });
    const payRow = page.locator('tr', { hasText: paymentRef });
    await expect(payRow).toBeVisible();
    await expect(payRow.getByText(/Given to:\s*E2E Committee Voter/i)).toBeVisible();

    // 2. Also submit an Assistance Request as Member (no Urgent selector or Voice Explanation visible)
    await gov.openSidebarTab('Assistance');
    await page.getByRole('button', { name: 'New Assistance Request' }).click();
    await expect(page.getByText('Request Type')).toHaveCount(0);
    await expect(page.getByText('Voice Explanation for Approval')).toHaveCount(0);
    await page.locator('form input[type="text"]').first().fill('Priority Alert Beneficiary');
    await page.locator('form input[type="number"]').fill('1000');
    const memberStreetSelect = page.getByTestId('assistance-street-select');
    await expect(memberStreetSelect).toBeVisible();
    await memberStreetSelect.selectOption('__other__');
    await page.getByTestId('assistance-street-other-input').fill('Member Custom Street');
    const asstReasonSelect = page.locator('form select[required]');
    const reasonOpt = await asstReasonSelect.locator('option').nth(1).getAttribute('value');
    if (reasonOpt) {
      await asstReasonSelect.selectOption(reasonOpt);
    }
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByText(/Assistance request .* created/i)).toBeVisible({ timeout: 10_000 });

    await auth.signOut();

    // 3. Sign in as Committee Voter & confirm Notification Bell prioritizes unread Assistance above payment alert
    await auth.signInWithUsername(COMMITTEE_USER, COMMITTEE_PASS);
    await auth.expectAuthenticatedDashboard();

    const notifBtn = page.getByRole('button', { name: 'Notifications' });
    await expect(notifBtn).toBeVisible();
    await notifBtn.click();

    const dialog = page.getByRole('dialog', { name: 'Notifications' });
    await expect(dialog).toBeVisible();
    const firstNotifBtn = dialog.locator('.max-h-80 button').first();
    await expect(firstNotifBtn).toContainText(/Priority · Assistance/i);
    await expect(dialog).toContainText(/Payment Handover · INR 500\.00/i);
    await page.locator('div.fixed.inset-0.z-40').click({ position: { x: 5, y: 5 } });
    await expect(dialog).toHaveCount(0);

    // Committee member creates an Urgent request with a voice explanation for other reviewers
    await gov.openSidebarTab('Assistance');
    await page.getByRole('button', { name: 'New Assistance Request' }).click();
    await expect(page.getByText('Request Type')).toBeVisible();
    await expect(page.getByText('Voice Explanation for Approval')).toBeVisible();
    await page.locator('form input[type="text"]').first().fill('Urgent Committee Voice Case');
    await page.locator('form input[type="number"]').fill('1500');
    // Select Urgent (emergency value)
    await page.locator('form select', { has: page.locator('option[value="emergency"]') }).selectOption('emergency');
    const comReasonSelect = page.locator('form select[required]');
    const comReasonOpt = await comReasonSelect.locator('option').nth(1).getAttribute('value');
    if (comReasonOpt) {
      await comReasonSelect.selectOption(comReasonOpt);
    }
    // Upload valid WEBM magic bytes audio file via the fallback input
    await page.locator('form input[type="file"][accept*="audio"]').setInputFiles({
      name: 'committee-explanation.webm',
      mimeType: 'audio/webm',
      buffer: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x00]),
    });
    await expect(page.locator('form audio')).toBeVisible();
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByText(/Assistance request .* created/i)).toBeVisible({ timeout: 10_000 });

    const urgentCard = page
      .locator('div.rounded-xl')
      .filter({ hasText: 'Urgent Committee Voice Case' })
      .first();
    await expect(urgentCard).toContainText(/Urgent \(1 approval\)/i);
    await expect(urgentCard).toContainText(/Voice Explanation for Approval/i);

    // Lazy load: audio must NOT be mounted or fetched until user clicks "More"
    await expect(urgentCard.locator('audio')).toHaveCount(0);
    const lazyAttRequests: string[] = [];
    const onRequest = (req: import('@playwright/test').Request) => {
      if (req.url().includes('/api/attachments/')) {
        lazyAttRequests.push(req.url());
      }
    };
    page.on('request', onRequest);

    const moreBtn = urgentCard.getByTestId('more-recordings-btn');
    await expect(moreBtn).toBeVisible();
    await moreBtn.click();
    await expect(urgentCard.locator('audio')).toBeVisible({ timeout: 10_000 });
    expect(lazyAttRequests.length).toBeGreaterThanOrEqual(1);
    page.off('request', onRequest);

    // Creator (COMMITTEE_USER) sees Delete Recording button; another user (ADMIN_USER) is blocked (403)
    const deleteVoiceBtn = urgentCard.locator('[data-testid^="delete-voice-btn-"]').first();
    await expect(deleteVoiceBtn).toBeVisible();
    const voiceAttIdMatch = (await deleteVoiceBtn.getAttribute('data-testid'))?.replace(
      'delete-voice-btn-',
      ''
    );
    expect(voiceAttIdMatch).toBeTruthy();

    const adminDeleteAttempt = await page.evaluate(
      async ({ admUser, admPass, attId }) => {
        const loginRes = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: admUser, password: admPass }),
        });
        const { token } = await loginRes.json();
        const delRes = await fetch(`/api/attachments/${attId}/voice`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        return { status: delRes.status };
      },
      { admUser: ADMIN_USER, admPass: ADMIN_PASS, attId: voiceAttIdMatch! }
    );
    expect(adminDeleteAttempt.status).toBe(403);

    // Creator deletes their own voice recording via UI confirmation
    await deleteVoiceBtn.click();
    await urgentCard.getByTestId(`confirm-delete-voice-${voiceAttIdMatch}`).click();
    await expect(page.getByText(/Voice recording deleted/i)).toBeVisible({ timeout: 10_000 });
    await expect(urgentCard.getByTestId('more-recordings-btn')).toHaveCount(0);

    await auth.signOut();
  });

  test('treasurer sees notification bell while member is blocked from push/notifications, and SSO/RBAC gates protect admin edit and approve-all endpoints', async ({
    page,
  }) => {
    expect(TREASURER_USER).toBeTruthy();
    expect(MEMBER_USER).toBeTruthy();
    expect(ADMIN_USER).toBeTruthy();
    expect(COMMITTEE_USER).toBeTruthy();

    const auth = new AuthDriver(page);
    await auth.signInWithUsername(TREASURER_USER, TREASURER_PASS);
    await auth.expectAuthenticatedDashboard();
    await expect(page.getByRole('button', { name: 'Notifications' })).toBeVisible();
    await auth.signOut();

    await auth.signInWithUsername(MEMBER_USER, MEMBER_PASS);
    await auth.expectAuthenticatedDashboard();
    await expect(page.getByRole('button', { name: 'Notifications' })).toHaveCount(0);

    const apiChecks = await page.evaluate(
      async ({ memberUser, memberPass, adminUser, adminPass, committeeUser, committeePass }) => {
        async function login(username: string, password: string) {
          const r = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password }),
          });
          return (await r.json()).token as string;
        }
        const [memTok, admTok, comTok] = await Promise.all([
          login(memberUser, memberPass),
          login(adminUser, adminPass),
          login(committeeUser, committeePass),
        ]);

        const fakeId = '00000000-0000-4000-8000-000000000099';
        const recipientsRes = await fetch('/api/contributions/recipients', {
          headers: { Authorization: `Bearer ${memTok}` },
        });
        const recipientsJson = await recipientsRes.json();

        const memPushStatus = (
          await fetch('/api/push/vapid-public-key', {
            headers: { Authorization: `Bearer ${memTok}` },
          })
        ).status;

        const memVoiceBlockedStatus = (
          await fetch('/api/assistance', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memTok}` },
            body: JSON.stringify({
              beneficiaryNameEn: 'Member Voice Blocked',
              requestedAmount: 500,
              reason: 'Test',
              voiceAttachment: {
                fileName: 'blocked.webm',
                mimeType: 'audio/webm',
                fileDataBase64: 'data:audio/webm;base64,GkXfo59ChoEBAA==',
              },
            }),
          })
        ).status;

        const comApproveAllStatus = (
          await fetch('/api/contributions/payments/approve-all', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${comTok}` },
            body: '{}',
          })
        ).status;

        const memEditAssistRes = await fetch(`/api/assistance/${fakeId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memTok}` },
          body: JSON.stringify({ beneficiaryNameEn: 'Blocked' }),
        });

        const comEditAssistRes = await fetch(`/api/assistance/${fakeId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${comTok}` },
          body: JSON.stringify({ beneficiaryNameEn: 'Committee Needs SSO' }),
        });

        const admApproveAllRes = await fetch('/api/contributions/payments/approve-all', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admTok}` },
          body: '{}',
        });

        const admEditAssistRes = await fetch(`/api/assistance/${fakeId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admTok}` },
          body: JSON.stringify({ beneficiaryNameEn: 'Needs SSO' }),
        });

        return {
          recipientsStatus: recipientsRes.status,
          hasCommitteeAndTreasurers: Array.isArray(recipientsJson.committeeAndTreasurers),
          hasAllMembers: Array.isArray(recipientsJson.allMembers),
          memPushStatus,
          memVoiceBlockedStatus,
          comApproveAllStatus,
          memEditAssist: { status: memEditAssistRes.status, code: (await memEditAssistRes.json()).code },
          comEditAssist: { status: comEditAssistRes.status, code: (await comEditAssistRes.json()).code },
          admApproveAll: { status: admApproveAllRes.status, code: (await admApproveAllRes.json()).code },
          admEditAssist: { status: admEditAssistRes.status, code: (await admEditAssistRes.json()).code },
        };
      },
      {
        memberUser: MEMBER_USER,
        memberPass: MEMBER_PASS,
        adminUser: ADMIN_USER,
        adminPass: ADMIN_PASS,
        committeeUser: COMMITTEE_USER,
        committeePass: COMMITTEE_PASS,
      }
    );

    expect(apiChecks.recipientsStatus).toBe(200);
    expect(apiChecks.hasCommitteeAndTreasurers).toBe(true);
    expect(apiChecks.hasAllMembers).toBe(true);
    expect(apiChecks.memPushStatus).toBe(403);
    expect(apiChecks.memVoiceBlockedStatus).toBe(403);
    expect(apiChecks.comApproveAllStatus).toBe(403);
    expect(apiChecks.memEditAssist.status).toBe(403);
    expect(apiChecks.memEditAssist.code).not.toBe('SSO_REQUIRED');
    expect(apiChecks.comEditAssist).toEqual({ status: 403, code: 'SSO_REQUIRED' });
    expect(apiChecks.admApproveAll).toEqual({ status: 403, code: 'SSO_REQUIRED' });
    expect(apiChecks.admEditAssist).toEqual({ status: 403, code: 'SSO_REQUIRED' });

    await auth.signOut();
  });

  test('JPG, PNG, and PDF attachments are accepted in public assistance and member contribution forms', async ({
    page,
  }) => {
    expect(MEMBER_USER).toBeTruthy();

    if (process.env.SQL_HOST || process.env.DATABASE_URL) {
      await db
        .delete(rateLimitBuckets)
        .where(
          sql`${rateLimitBuckets.bucketKey} LIKE 'public-asst:%' OR ${rateLimitBuckets.bucketKey} LIKE 'login:%'`
        );
    }

    const landing = new LandingDriver(page);
    const auth = new AuthDriver(page);

    const jpgBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10, 0x45, 0x78, 0x69, 0x66]);
    const pngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const pdfBuffer = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('%PDF-1.7\n1 0 obj\n', 'ascii'),
    ]);

    // 1. Public Assistance UI with real JPG (including PNG bytes saved as .jpg) and PDF uploads
    await landing.goto();
    await landing.openAssistanceTab();

    await page.locator('form input[type="text"]').first().fill('E2E Upload Test');
    await page.locator('form input[type="text"]').nth(2).fill('Upload Beneficiary JPG');
    await page.locator('form input[type="number"]').fill('1200');
    const reasonSelect = page.locator('form select[required]');
    const firstValidReason = await reasonSelect.locator('option').nth(1).getAttribute('value');
    if (firstValidReason) {
      await reasonSelect.selectOption(firstValidReason);
    }

    // Upload a .jpg file whose bytes are PNG (common mobile/WhatsApp download case)
    await page.locator('form input[type="file"]').setInputFiles({
      name: 'whatsapp_proof.jpg',
      mimeType: 'image/jpeg',
      buffer: pngBuffer,
    });
    await expect(page.getByText('whatsapp_proof.jpg')).toBeVisible();
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByTestId('public-assistance-confirmation')).toBeVisible({
      timeout: 15_000,
    });

    // Submit a second public assistance request with a BOM-prefixed PDF
    await page.getByRole('button', { name: /Submit Another Request/i }).click();
    await page.locator('form input[type="text"]').first().fill('E2E Upload Test');
    await page.locator('form input[type="text"]').nth(2).fill('Upload Beneficiary PDF');
    await page.locator('form input[type="number"]').fill('1500');
    if (firstValidReason) {
      await page.locator('form select[required]').selectOption(firstValidReason);
    }
    await page.locator('form input[type="file"]').setInputFiles({
      name: 'bill_receipt.pdf',
      mimeType: 'application/pdf',
      buffer: pdfBuffer,
    });
    await expect(page.getByText('bill_receipt.pdf')).toBeVisible();
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByTestId('public-assistance-confirmation')).toBeVisible({
      timeout: 15_000,
    });

    // 2. Member Contribution UI with real JPEG, PDF, and PNG receipt uploads
    await auth.signInWithUsername(MEMBER_USER, MEMBER_PASS);
    await auth.expectAuthenticatedDashboard();
    const gov = new GovernanceDriver(page);
    await gov.openSidebarTab('Contributions');

    await page.getByRole('button', { name: 'Submit Contribution' }).click();
    await page.locator('form input[type="number"]').fill('425');
    await page.locator('input[placeholder*="UTR / Bank Ref"]').fill(`UPL-JPG-${Date.now()}`);
    await page.locator('form input[type="file"]').setInputFiles({
      name: 'member_receipt.jpg',
      mimeType: 'image/jpeg',
      buffer: jpgBuffer,
    });
    await expect(page.getByText('member_receipt.jpg')).toBeVisible();
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByText(/Payment submitted as Pending Verification/i)).toBeVisible({
      timeout: 15_000,
    });

    // Log another contribution with PDF proof
    await page.getByRole('button', { name: 'Submit Contribution' }).click();
    await page.locator('form input[type="number"]').fill('426');
    await page.locator('input[placeholder*="UTR / Bank Ref"]').fill(`UPL-PDF-${Date.now()}`);
    await page.locator('form input[type="file"]').setInputFiles({
      name: 'transfer_advice.pdf',
      mimeType: 'application/pdf',
      buffer: pdfBuffer,
    });
    await expect(page.getByText('transfer_advice.pdf')).toBeVisible();
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByText(/Payment submitted as Pending Verification/i)).toBeVisible({
      timeout: 15_000,
    });

    // Log another contribution with PNG proof
    await page.getByRole('button', { name: 'Submit Contribution' }).click();
    await page.locator('form input[type="number"]').fill('427');
    await page.locator('input[placeholder*="UTR / Bank Ref"]').fill(`UPL-PNG-${Date.now()}`);
    await page.locator('form input[type="file"]').setInputFiles({
      name: 'screenshot_proof.png',
      mimeType: 'image/png',
      buffer: pngBuffer,
    });
    await expect(page.getByText('screenshot_proof.png')).toBeVisible();
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByText(/Payment submitted as Pending Verification/i)).toBeVisible({
      timeout: 15_000,
    });

    await auth.signOut();
  });

  test('admin can enable/disable public assistance request form and API enforces disabled state', async ({
    page,
  }) => {
    expect(ADMIN_USER).toBeTruthy();
    expect(ADMIN_PASS).toBeTruthy();

    const auth = new AuthDriver(page);
    const gov = new GovernanceDriver(page);
    const landing = new LandingDriver(page);

    try {
      // Elevate browser /api/auth/me authMethod for UI testing and persist toggle directly in Postgres
      await page.route('**/api/auth/me', async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        if (json?.user) {
          json.user.authMethod = 'sso';
        }
        await route.fulfill({ response, json });
      });

      await page.route('**/api/admin/site-config', async (route) => {
        if (route.request().method() === 'PUT') {
          const payload = route.request().postDataJSON();
          const enabled = payload?.publicAssistanceEnabled !== false;
          await db.update(siteSettings).set({ publicAssistanceEnabled: enabled });
          const [row] = await db.select().from(siteSettings).limit(1);
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ config: row }),
          });
          return;
        }
        await route.continue();
      });

      await auth.signInWithUsername(ADMIN_USER, ADMIN_PASS);
      await auth.expectAuthenticatedDashboard();

      // Confirm public assistance toggle is NOT shown under Assistance tab
      await gov.openSidebarTab('Assistance');
      await expect(page.getByTestId('toggle-public-assistance-btn')).toHaveCount(0);

      // Admin enables/disables public assistance exclusively from Landing Page settings
      await gov.openSidebarTab('Landing Page');
      const landingCheckbox = page.getByTestId('landing-public-assistance-checkbox');
      await expect(landingCheckbox).toBeVisible();
      await expect(landingCheckbox).toBeChecked();
      await landingCheckbox.uncheck();
      await expect(landingCheckbox).not.toBeChecked();
      await page.getByRole('button', { name: /^Save$/i }).click();
      await expect(page.getByText(/Landing page updated/i)).toBeVisible();

      await page.unroute('**/api/auth/me');
      await auth.signOut();

      // Unauthenticated landing page hides Assistance Request nav while keeping Track Request visible
      await landing.goto();
      await expect(
        page.locator('header button:visible').filter({ hasText: /^(Assistance Request|உதவி கோரிக்கை)$/ })
      ).toHaveCount(0);
      await expect(
        page.locator('header button:visible').filter({ hasText: /^(Track Request|நிலை அறிக்கை)$/ })
      ).toHaveCount(1);

      // Direct API call to POST /api/public/assistance fails with 403 PUBLIC_ASSISTANCE_DISABLED
      const blockedRes = await page.request.post('/api/public/assistance', {
        data: {
          publicRequesterName: 'Blocked Visitor',
          beneficiaryNameEn: 'Blocked Beneficiary',
          requestedAmount: 500,
          currencyCode: 'INR',
          reason: 'Should be disabled',
        },
      });
      expect(blockedRes.status()).toBe(403);
      const blockedJson = await blockedRes.json();
      expect(blockedJson.code).toBe('PUBLIC_ASSISTANCE_DISABLED');

      // Re-enable public assistance and verify UI form returns
      await db.update(siteSettings).set({ publicAssistanceEnabled: true });
      await landing.goto();
      await expect(
        page.locator('header button:visible').filter({ hasText: /^(Assistance Request|உதவி கோரிக்கை)$/ }).first()
      ).toBeVisible();
    } finally {
      await db.update(siteSettings).set({ publicAssistanceEnabled: true });
    }
  });

  test('assistance search prioritizes pending requests, supports status/generic search + 5/10/All pagination, WhatsApp votes + lazy-load recordings, and requires payout attachment', async ({
    page,
  }) => {
    expect(COMMITTEE_USER).toBeTruthy();
    expect(COMMITTEE_PASS).toBeTruthy();
    expect(COMMITTEE_MEMBER_ID).toBeTruthy();
    expect(TREASURER_USER).toBeTruthy();
    expect(TREASURER_PASS).toBeTruthy();

    const suffix = Date.now().toString(36).toUpperCase();
    const createdReqIds: string[] = [];
    const createdRoundIds: string[] = [];
    const createdVoteIds: string[] = [];
    const createdAttIds: string[] = [];
    const TINY_PNG_DATA_URL =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    let prevCommitteeAvatar: string | null | undefined = undefined;

    try {
      const [existingCommitteeAcc] = await db
        .select({
          id: userAccounts.id,
          username: userAccounts.username,
          avatarDataUrl: userAccounts.avatarDataUrl,
          tokenVersion: userAccounts.tokenVersion,
        })
        .from(userAccounts)
        .where(eq(userAccounts.memberId, COMMITTEE_MEMBER_ID))
        .limit(1);
      if (existingCommitteeAcc) {
        prevCommitteeAvatar = existingCommitteeAcc.avatarDataUrl ?? null;
        await db
          .update(userAccounts)
          .set({ avatarDataUrl: TINY_PNG_DATA_URL })
          .where(eq(userAccounts.id, existingCommitteeAcc.id));
      }

      const now = Date.now();
      const seedSpecs = [
        { num: `REQ-E2E-P1-${suffix}`, ben: `E2E Pending Alpha ${suffix}`, status: 'pending_approval', type: 'normal', offsetMs: -100_000 },
        { num: `REQ-E2E-P2-${suffix}`, ben: `E2E Pending Beta ${suffix}`, status: 'pending_approval', type: 'emergency', offsetMs: -90_000 },
        { num: `REQ-E2E-P3-${suffix}`, ben: `E2E Pending Gamma ${suffix}`, status: 'pending_approval', type: 'normal', offsetMs: -80_000 },
        { num: `REQ-E2E-AP-${suffix}`, ben: `E2E Approved Ready ${suffix}`, status: 'approved', type: 'normal', offsetMs: -10_000 },
        { num: `REQ-E2E-PD1-${suffix}`, ben: `E2E Searchable Paid Elder ${suffix}`, status: 'paid', type: 'normal', offsetMs: -5_000 },
        { num: `REQ-E2E-PD2-${suffix}`, ben: `E2E Paid Second ${suffix}`, status: 'paid', type: 'normal', offsetMs: -4_000 },
        { num: `REQ-E2E-RJ-${suffix}`, ben: `E2E Rejected Case ${suffix}`, status: 'rejected', type: 'normal', offsetMs: -1_000 },
      ];

      for (const spec of seedSpecs) {
        const [reqRow] = await db
          .insert(assistanceRequests)
          .values({
            requestNumber: spec.num,
            publicRequesterName: 'E2E Search Suite',
            beneficiaryNameEn: spec.ben,
            requestedAmount: '750.00',
            currencyCode: 'INR',
            reason: `E2E Test Case ${spec.num}`,
            requestType: spec.type,
            status: spec.status,
            createdAt: new Date(now + spec.offsetMs),
            updatedAt: new Date(now + spec.offsetMs),
          })
          .returning();
        createdReqIds.push(reqRow.id);

        if (spec.num === `REQ-E2E-P1-${suffix}`) {
          const [openRoundRow] = await db
            .insert(approvalRounds)
            .values({
              assistanceRequestId: reqRow.id,
              eligibleCommitteeCount: 3,
              requiredApprovals: 2,
              approvalType: 'normal',
            })
            .returning();
          createdRoundIds.push(openRoundRow.id);

          await db.insert(approvalEligibleMembers).values({
            approvalRoundId: openRoundRow.id,
            committeeMemberId: COMMITTEE_MEMBER_ID,
          });
        }

        if (spec.status === 'rejected') {
          const [roundRow] = await db
            .insert(approvalRounds)
            .values({
              assistanceRequestId: reqRow.id,
              eligibleCommitteeCount: 2,
              requiredApprovals: 1,
              approvalType: 'normal',
              closedAt: new Date(),
            })
            .returning();
          createdRoundIds.push(roundRow.id);

          await db.insert(approvalEligibleMembers).values({
            approvalRoundId: roundRow.id,
            committeeMemberId: COMMITTEE_MEMBER_ID,
          });

          const [voteApp] = await db
            .insert(assistanceApprovals)
            .values({
              approvalRoundId: roundRow.id,
              committeeMemberId: COMMITTEE_MEMBER_ID,
              decision: 'approved',
              comments: 'Initial support comment',
            })
            .returning();
          createdVoteIds.push(voteApp.id);

          const [otherMember] = await db
            .select({ id: sql<string>`id` })
            .from(sql`members`)
            .where(sql`id <> ${COMMITTEE_MEMBER_ID}`)
            .limit(1);

          if (otherMember) {
            const [voteRej] = await db
              .insert(assistanceApprovals)
              .values({
                approvalRoundId: roundRow.id,
                committeeMemberId: otherMember.id,
                decision: 'rejected',
                comments: 'Insufficient documents',
              })
              .returning();
            createdVoteIds.push(voteRej.id);

            const webmBase64 = Buffer.from([
              0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x00,
            ]).toString('base64');
            const [voiceAtt] = await db
              .insert(attachments)
              .values({
                entityType: 'assistance_approval',
                entityId: voteRej.id,
                fileName: 'vote-reject-note.webm',
                mimeType: 'audio/webm',
                sizeBytes: 10,
                fileDataBase64: webmBase64,
              })
              .returning();
            createdAttIds.push(voiceAtt.id);
            await db
              .update(assistanceApprovals)
              .set({ voiceAttachmentId: voiceAtt.id })
              .where(eq(assistanceApprovals.id, voteRej.id));

            // Also seed a request-level voice explanation attachment for the full-width card toggle
            const [reqVoiceAtt] = await db
              .insert(attachments)
              .values({
                entityType: 'assistance_request',
                entityId: reqRow.id,
                fileName: 'request-explanation.webm',
                mimeType: 'audio/webm',
                sizeBytes: 10,
                fileDataBase64: webmBase64,
              })
              .returning();
            createdAttIds.push(reqVoiceAtt.id);
          }
        }
      }

      const auth = new AuthDriver(page);
      const gov = new GovernanceDriver(page);

      // 1. Committee user checks priority order, 5/10/All pagination, search, WhatsApp votes & lazy-load recordings
      await page.route('**/api/auth/login', async (route) => {
        const response = await route.fetch();
        if (response.status() === 200) {
          const json = await response.json();
          if (json?.user) {
            json.user.authMethod = 'sso';
          }
          await route.fulfill({ response, json });
        } else {
          await route.fulfill({ response });
        }
      });
      await page.route('**/api/auth/me', async (route) => {
        const response = await route.fetch();
        if (response.status() === 200) {
          const json = await response.json();
          if (json?.user) {
            json.user.authMethod = 'sso';
          }
          await route.fulfill({ response, json });
        } else {
          await route.fulfill({ response });
        }
      });
      await page.route('**/api/assistance?*', async (route) => {
        const response = await route.fetch();
        if (response.status() === 200) {
          const json = await response.json();
          if (Array.isArray(json?.requests)) {
            for (const reqItem of json.requests) {
              if (reqItem.id === createdReqIds[0] && reqItem.round) {
                reqItem.round.isEligibleVoter = true;
              }
            }
          }
          await route.fulfill({ response, json });
        } else {
          await route.fulfill({ response });
        }
      });
      await page.route('**/api/assistance', async (route) => {
        if (route.request().method() === 'GET') {
          const response = await route.fetch();
          if (response.status() === 200) {
            const json = await response.json();
            if (Array.isArray(json?.requests)) {
              for (const reqItem of json.requests) {
                if (reqItem.id === createdReqIds[0] && reqItem.round) {
                  reqItem.round.isEligibleVoter = true;
                }
              }
            }
            await route.fulfill({ response, json });
            return;
          }
        }
        await route.continue();
      });
      await auth.signInWithUsername(COMMITTEE_USER, COMMITTEE_PASS);
      await auth.expectAuthenticatedDashboard();
      await gov.openSidebarTab('Assistance');

      await expect(page.getByTestId('assistance-filter-toolbar')).toBeVisible();
      // Default page size is 5 -> at most 5 cards rendered on page 1
      await expect(page.locator('[data-testid^="assistance-card-"]')).toHaveCount(5);

      // Priority to pending: first 3 cards on page 1 must be pending requests despite older timestamps
      const firstThreeTexts = await page
        .locator('[data-testid^="assistance-card-"]')
        .evaluateAll((els) => els.slice(0, 3).map((e) => e.textContent || ''));
      for (const txt of firstThreeTexts) {
        expect(txt).toMatch(/Pending/i);
      }

      // Pagination Next & Page Size 10 / All
      await page.getByTestId('assistance-pagination-next').click();
      await expect(page.getByText(/^2 \/ /)).toBeVisible();
      await page.getByTestId('page-size-10').click();
      await expect(async () => {
        expect(await page.locator('[data-testid^="assistance-card-"]').count()).toBeGreaterThanOrEqual(7);
      }).toPass({ timeout: 10_000 });
      await page.getByTestId('page-size-all').click();
      await expect(async () => {
        expect(await page.locator('[data-testid^="assistance-card-"]').count()).toBeGreaterThanOrEqual(7);
      }).toPass({ timeout: 10_000 });

      // Filter by Rejected -> inspect WhatsApp-style Poll votes, voter avatar, View votes modal & lazy-loaded vote recording
      await page.getByTestId('assistance-status-filter').selectOption('rejected');
      const rejectedCard = page.getByTestId(`assistance-card-REQ-E2E-RJ-${suffix}`);
      await expect(rejectedCard).toBeVisible();
      const pollSection = rejectedCard.getByTestId('whatsapp-votes-section');
      await expect(pollSection).toContainText(/Approved \(1\)/i);
      await expect(pollSection).toContainText(/Rejected \(1\)/i);
      // Simplified poll wrapper must NOT duplicate request ID or beneficiary details inside the poll options wrapper
      await expect(pollSection).not.toContainText(`REQ-E2E-RJ-${suffix}`);
      await expect(pollSection.getByTestId(`poll-option-approved-REQ-E2E-RJ-${suffix}`)).toBeVisible();
      await expect(pollSection.getByTestId(`poll-option-rejected-REQ-E2E-RJ-${suffix}`)).toBeVisible();
      await expect(pollSection.locator('img[src^="data:image/png;base64,"]').first()).toBeVisible();
      // Voter names/comments must NOT be rendered inline below radio buttons; shown inside View votes modal
      await expect(rejectedCard.getByText('Initial support comment')).toHaveCount(0);
      await expect(rejectedCard.getByText('Insufficient documents')).toHaveCount(0);

      // Open WhatsApp-style "View votes" Poll Details modal & verify comments + audio recording player
      await rejectedCard.getByTestId(`view-votes-btn-REQ-E2E-RJ-${suffix}`).click();
      const pollModal = page.getByTestId('whatsapp-poll-details-modal');
      await expect(pollModal).toBeVisible();
      await expect(pollModal).toContainText('Initial support comment');
      await expect(pollModal).toContainText('Insufficient documents');
      await expect(pollModal.locator('img[src^="data:image/png;base64,"]').first()).toBeVisible();
      await expect(pollModal.locator('audio')).toBeVisible({ timeout: 10_000 });
      await pollModal.getByRole('button', { name: 'Close' }).last().click();
      await expect(pollModal).toHaveCount(0);

      // Request Voice Explanation panel lazy-loaded only on click, full width, request recording only
      await expect(rejectedCard.locator('audio')).toHaveCount(0);
      const voiceBtn = rejectedCard.getByTestId('more-recordings-btn');
      await expect(voiceBtn).toContainText(/Voice Explanation for the Request \(1\)/i);
      await voiceBtn.click();
      const voicePanel = rejectedCard.getByTestId('lazy-recordings-panel');
      await expect(voicePanel).toBeVisible();
      await expect(voicePanel).toContainText('request-explanation.webm');
      await expect(voicePanel).not.toContainText('vote-reject-note.webm');
      await expect(voicePanel.locator('audio')).toBeVisible({ timeout: 10_000 });

      // Clear filter and test committee member casting and updating their vote
      await page.getByRole('button', { name: 'Clear' }).click();
      const openPendingReqId = createdReqIds[0];
      const openPendingRoundId = createdRoundIds[0];
      const votePayloads: any[] = [];
      await page.route(`**/api/assistance/${openPendingReqId}/vote`, async (route) => {
        const body = route.request().postDataJSON();
        votePayloads.push(body);
        const decision = body.decision === 'rejected' ? 'rejected' : 'approved';
        const comments = String(body.comments || '').trim() || null;

        const [existingVote] = await db
          .select()
          .from(assistanceApprovals)
          .where(eq(assistanceApprovals.approvalRoundId, openPendingRoundId))
          .limit(1);

        if (existingVote) {
          await db
            .update(assistanceApprovals)
            .set({ decision, comments, decidedAt: new Date() })
            .where(eq(assistanceApprovals.id, existingVote.id));
        } else {
          await db.insert(assistanceApprovals).values({
            approvalRoundId: openPendingRoundId,
            committeeMemberId: COMMITTEE_MEMBER_ID,
            decision,
            comments,
          });
        }

        const allVotes = await db
          .select()
          .from(assistanceApprovals)
          .where(eq(assistanceApprovals.approvalRoundId, openPendingRoundId));
        const approvedCount = allVotes.filter((v) => v.decision === 'approved').length;
        const rejectedCount = allVotes.filter((v) => v.decision === 'rejected').length;

        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'pending_approval',
            approvedCount,
            rejectedCount,
            requiredApprovals: 2,
            updated: Boolean(existingVote),
          }),
        });
      });

      const openPendingCard = page.getByTestId(`assistance-card-REQ-E2E-P1-${suffix}`);
      await expect(openPendingCard).toBeVisible({ timeout: 10_000 });

      // Cast initial Approve vote
      await openPendingCard.getByTestId(`poll-option-approved-REQ-E2E-P1-${suffix}`).click();
      await page.locator('textarea').last().fill('Initial vote approve');
      await page.getByRole('button', { name: 'Submit Vote' }).click();
      await expect(openPendingCard.getByTestId('whatsapp-votes-section')).toContainText(
        /Approved \(1\)/i,
        { timeout: 10_000 }
      );
      await openPendingCard.getByTestId(`view-votes-btn-REQ-E2E-P1-${suffix}`).click();
      await expect(page.getByTestId('whatsapp-poll-details-modal')).toContainText(
        'Initial vote approve'
      );
      await page.getByTestId('whatsapp-poll-details-modal').getByRole('button', { name: 'Close' }).last().click();

      // Update previously cast vote from Approve -> Reject while still pending_approval
      await openPendingCard.getByTestId(`poll-option-rejected-REQ-E2E-P1-${suffix}`).click();
      await expect(page.getByText(/Update Committee Vote/i)).toBeVisible();
      await page.locator('textarea').last().fill('Updated vote reject reason');
      await page.getByRole('button', { name: 'Update Vote' }).click();
      await expect(openPendingCard.getByTestId('whatsapp-votes-section')).toContainText(
        /Approved \(0\)/i,
        { timeout: 10_000 }
      );
      await expect(openPendingCard.getByTestId('whatsapp-votes-section')).toContainText(
        /Rejected \(1\)/i
      );
      await openPendingCard.getByTestId(`view-votes-btn-REQ-E2E-P1-${suffix}`).click();
      await expect(page.getByTestId('whatsapp-poll-details-modal')).toContainText(
        'Updated vote reject reason'
      );
      await page.getByTestId('whatsapp-poll-details-modal').getByRole('button', { name: 'Close' }).last().click();
      expect(votePayloads).toHaveLength(2);
      expect(votePayloads[0].decision).toBe('approved');
      expect(votePayloads[1].decision).toBe('rejected');

      await page.unroute(`**/api/assistance/${openPendingReqId}/vote`);
      await page.unroute('**/api/auth/login');
      await page.unroute('**/api/auth/me');
      await page.unroute('**/api/assistance?*');
      await page.unroute('**/api/assistance');

      // Test generic search
      await page.getByTestId('assistance-search-input').fill(`Searchable Paid Elder ${suffix}`);
      await expect(page.getByTestId(`assistance-card-REQ-E2E-PD1-${suffix}`)).toBeVisible({
        timeout: 10_000,
      });
      await expect(page.getByTestId(`assistance-card-REQ-E2E-RJ-${suffix}`)).toHaveCount(0);

      await auth.signOut();

      // 2. Treasurer payout modal enforces mandatory receipt attachment before submitting
      let payoutPostedPayload: any = null;
      await page.route('**/api/auth/me', async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        if (json?.user) {
          json.user.authMethod = 'sso';
        }
        await route.fulfill({ response, json });
      });
      await page.route(`**/api/assistance/${createdReqIds[3]}/payout`, async (route) => {
        payoutPostedPayload = route.request().postDataJSON();
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ transactionNumber: 'TXN-E2E-PROOF' }),
        });
      });

      await auth.signInWithUsername(TREASURER_USER, TREASURER_PASS);
      await auth.expectAuthenticatedDashboard();
      await gov.openSidebarTab('Assistance');

      await page.getByTestId('assistance-status-filter').selectOption('approved');
      const approvedCard = page.getByTestId(`assistance-card-REQ-E2E-AP-${suffix}`);
      await expect(approvedCard).toBeVisible();
      await approvedCard.getByRole('button', { name: 'Execute Payout' }).click();

      await page.getByPlaceholder('NEFT / UPI / Voucher Reference').fill(`VCH-${suffix}`);
      // Attempt submit WITHOUT uploading attachment -> blocked in UI with error message
      await page.getByRole('button', { name: /Confirm & Post Payout/i }).click();
      await expect(
        page.getByText(/Please upload a payout receipt or supporting proof document/i)
      ).toBeVisible();
      expect(payoutPostedPayload).toBeNull();

      // Attach valid PNG receipt and confirm payout
      const pngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
      await page.getByTestId('payout-attachment-input').setInputFiles({
        name: 'payout-receipt.png',
        mimeType: 'image/png',
        buffer: pngBuffer,
      });
      await expect(page.getByText('payout-receipt.png')).toBeVisible();
      await page.getByRole('button', { name: /Confirm & Post Payout/i }).click();
      await expect(page.getByText(/Assistance payout executed and posted \(TXN-E2E-PROOF\)/i)).toBeVisible({
        timeout: 10_000,
      });
      expect(payoutPostedPayload?.attachment?.fileName).toBe('payout-receipt.png');
      expect(payoutPostedPayload?.attachment?.mimeType).toBe('image/png');

      await auth.signOut();
    } finally {
      if (createdAttIds.length > 0) {
        await db.delete(attachments).where(inArray(attachments.id, createdAttIds));
      }
      if (createdVoteIds.length > 0) {
        await db.delete(assistanceApprovals).where(inArray(assistanceApprovals.id, createdVoteIds));
      }
      if (createdRoundIds.length > 0) {
        await db
          .delete(assistanceApprovals)
          .where(inArray(assistanceApprovals.approvalRoundId, createdRoundIds));
        await db
          .delete(approvalEligibleMembers)
          .where(inArray(approvalEligibleMembers.approvalRoundId, createdRoundIds));
        await db.delete(approvalRounds).where(inArray(approvalRounds.id, createdRoundIds));
      }
      if (prevCommitteeAvatar !== undefined) {
        await db
          .update(userAccounts)
          .set({ avatarDataUrl: prevCommitteeAvatar })
          .where(eq(userAccounts.memberId, COMMITTEE_MEMBER_ID));
      }
      if (createdReqIds.length > 0) {
        await db.delete(assistanceRequests).where(inArray(assistanceRequests.id, createdReqIds));
      }
    }
  });

  test('public assistance assigns YYYYMMDDNNNNNN reference and tracks by date plus six-digit sequence number', async ({
    page,
  }) => {
    const landing = new LandingDriver(page);
    let createdRequestNumber = '';

    try {
      if (process.env.SQL_HOST || process.env.DATABASE_URL) {
        await db
          .delete(rateLimitBuckets)
          .where(
            sql`${rateLimitBuckets.bucketKey} LIKE 'public-asst:%' OR ${rateLimitBuckets.bucketKey} LIKE 'track:%'`
          );
      }

      await landing.goto();
      await landing.openAssistanceTab();

      await page.locator('form input[type="text"]').first().fill('E2E Track Suite');
      await page.locator('form input[type="text"]').nth(2).fill('E2E Sequence Beneficiary');
      await page.locator('form input[type="number"]').fill('900');
      const reasonSelect = page.locator('form select[required]');
      const firstValidReason = await reasonSelect.locator('option').nth(1).getAttribute('value');
      if (firstValidReason) {
        await reasonSelect.selectOption(firstValidReason);
      }
      await page.locator('form button[type="submit"]').click();

      await expect(page.getByTestId('public-assistance-confirmation')).toBeVisible({
        timeout: 15_000,
      });
      createdRequestNumber = ((await page.getByTestId('public-receipt-number').textContent()) || '').trim();
      expect(createdRequestNumber).toMatch(/^\d{14}$/);

      const expectedIsoDate = `${createdRequestNumber.slice(0, 4)}-${createdRequestNumber.slice(4, 6)}-${createdRequestNumber.slice(6, 8)}`;
      const expectedSeq = createdRequestNumber.slice(8, 14);

      // Click Check Status in Request Tracker -> auto-populates date & 6-digit sequence -> submit
      await page.getByRole('button', { name: /Check Status in Request Tracker/i }).click();
      await expect(page.getByTestId('track-date-input')).toHaveValue(expectedIsoDate);
      await expect(page.getByTestId('track-sequence-input')).toHaveValue(expectedSeq);
      await expect(page.getByTestId('track-composed-preview')).toHaveText(createdRequestNumber);

      await page.locator('form button[type="submit"]').click();
      await expect(page.getByText(createdRequestNumber).first()).toBeVisible({ timeout: 10_000 });
      await expect(page.getByText(/INR\s*900\.00/)).toBeVisible();
      // Public tracker must never leak beneficiary PII
      await expect(page.getByText('E2E Sequence Beneficiary')).toHaveCount(0);

      // Re-submit using unpadded sequence digits (e.g., "1" instead of "000001")
      const trimmedSeq = String(Number(expectedSeq));
      await landing.submitTrackerLookup(expectedIsoDate, trimmedSeq);
      await expect(page.getByTestId('track-composed-preview')).toHaveText(createdRequestNumber);
      await expect(page.getByText(createdRequestNumber).first()).toBeVisible({ timeout: 10_000 });
    } finally {
      if (createdRequestNumber) {
        const rows = await db
          .select({ id: assistanceRequests.id })
          .from(assistanceRequests)
          .where(eq(assistanceRequests.requestNumber, createdRequestNumber));
        const ids = rows.map((r) => r.id);
        if (ids.length > 0) {
          await db.delete(approvalRounds).where(inArray(approvalRounds.assistanceRequestId, ids));
          await db.delete(assistanceRequests).where(inArray(assistanceRequests.id, ids));
        }
      }
    }
  });

  test('super_admin is hidden from role assignment, cannot be modified by admins, has all admin access, and can self-update', async ({
    page,
  }) => {
    expect(ADMIN_USER).toBeTruthy();
    expect(ADMIN_PASS).toBeTruthy();
    expect(MEMBER_USER).toBeTruthy();

    const suffix = crypto.randomBytes(4).toString('hex');
    const saUsername = `e2e_sec_sup_${suffix}`;
    const saPassword = `Sup3r!${crypto.randomBytes(8).toString('hex')}`;
    const saMemberNumber = `E2E-SUP-${suffix}`;
    let saMemberId = '';
    let saAccountId = '';

    if (process.env.SQL_HOST || process.env.DATABASE_URL) {
      await db
        .delete(rateLimitBuckets)
        .where(
          sql`${rateLimitBuckets.bucketKey} LIKE 'login%' OR ${rateLimitBuckets.bucketKey} LIKE 'public-%'`
        );
    }

    try {
      const [superAdminRole] = await db
        .select()
        .from(roles)
        .where(eq(roles.code, 'super_admin'))
        .limit(1);
      expect(superAdminRole).toBeTruthy();

      const [saMember] = await db
        .insert(members)
        .values({
          memberNumber: saMemberNumber,
          fullNameEn: `E2E Super Admin ${suffix}`,
          email: `${saUsername}@example.invalid`,
          contributionFrequency: 'non_contributor',
          expectedContributionAmount: '0.00',
          expectedContributionCurrency: 'INR',
          status: 'active',
        })
        .returning();
      saMemberId = saMember.id;

      const [saAccount] = await db
        .insert(userAccounts)
        .values({
          memberId: saMember.id,
          username: saUsername,
          recoveryEmail: `${saUsername}@example.invalid`,
          passwordHash: hashPassword(saPassword),
          avatarDataUrl:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          status: 'active',
        })
        .returning();
      saAccountId = saAccount.id;

      // Grant ONLY 'super_admin' role (never 'admin') to verify super_admin inherits all admin access
      await db.insert(memberRoles).values({
        memberId: saMember.id,
        roleId: superAdminRole.id,
        assignedBy: saAccount.id,
      });

      const auth = new AuthDriver(page);
      const gov = new GovernanceDriver(page);

      // 1. Admin views Members & Roles -> super_admin row is locked/uneditable, and super_admin role is NOT shown for assignment
      await page.route('**/api/auth/me', async (route) => {
        try {
          const response = await route.fetch();
          if (response.status() === 200) {
            const json = await response.json();
            if (json?.user) {
              json.user.authMethod = 'sso';
            }
            await route.fulfill({ response, json });
            return;
          }
          await route.fulfill({ response });
        } catch {
          await route.continue();
        }
      });

      await auth.signInWithUsername(ADMIN_USER, ADMIN_PASS);
      await auth.expectAuthenticatedDashboard();
      await gov.openSidebarTab('Members & Roles');

      const protectedBadge = page.getByTestId(`protected-super-admin-${saMemberNumber}`);
      await expect(protectedBadge).toBeVisible({ timeout: 10_000 });
      const saRow = page.locator('tr', { hasText: saMemberNumber });
      await expect(saRow.getByRole('button', { name: 'Edit' })).toHaveCount(0);
      await expect(saRow.getByRole('button', { name: 'Deactivate' })).toHaveCount(0);
      await expect(saRow.getByRole('button', { name: 'Login & Roles' })).toHaveCount(0);

      // Verify Member Details displays the user's profile picture when present
      await saRow.getByRole('button', { name: `E2E Super Admin ${suffix}` }).click();
      const detailsAvatar = page.getByTestId('member-details-avatar');
      await expect(detailsAvatar).toBeVisible({ timeout: 10_000 });
      await expect(detailsAvatar).toHaveAttribute('src', /^data:image\/png;base64,/);
      await page.getByRole('button', { name: 'Close' }).first().click();

      // Open Login & Roles on regular member and verify Super Admin checkbox does NOT exist
      const regularRow = page.locator('tr', { hasText: MEMBER_USER }).first();
      await regularRow.getByRole('button', { name: 'Login & Roles' }).click();
      await expect(page.getByText(/Assigned Roles \(Multiple Allowed\)/i)).toBeVisible();
      await expect(page.getByLabel('Super Admin')).toHaveCount(0);
      await expect(page.getByLabel('Admin', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Cancel' }).click();

      // Verify API rejects non-super_admin admin attempting to modify or assign super_admin
      const adminToken = await page.evaluate(
        async ({ u, p }) => {
          const r = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: u, password: p }),
          });
          return (await r.json()).token as string;
        },
        { u: ADMIN_USER, p: ADMIN_PASS }
      );
      const patchBlocked = await page.request.patch(`/api/members/${saMemberId}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        data: { fullNameEn: 'Tampered By Admin' },
      });
      expect(patchBlocked.status()).toBe(403);
      const rolesBlocked = await page.request.put(`/api/members/${saMemberId}/roles`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        data: { roles: ['member'] },
      });
      expect(rolesBlocked.status()).toBe(403);

      await page.unroute('**/api/auth/me');
      if (process.env.SQL_HOST || process.env.DATABASE_URL) {
        await db
          .delete(rateLimitBuckets)
          .where(
            sql`${rateLimitBuckets.bucketKey} LIKE 'login%'`
          );
      }
      await auth.signOut();

      // 2. Sign in as super_admin (who ONLY holds 'super_admin' role) -> verify ALL admin nav tabs, endpoints & self-update work
      await auth.signInWithUsername(saUsername, saPassword);
      await auth.expectAuthenticatedDashboard();

      for (const tabLabel of [
        'Dashboard',
        'Contributions',
        'Assistance',
        'Treasury',
        'Members & Roles',
        'Audit Trail',
        'Landing Page',
        'Manage Streets',
      ]) {
        await expect(page.locator('aside button').filter({ hasText: tabLabel }).first()).toBeVisible();
      }

      // Super Admin sees Edit and Login & Roles ONLY on their own row (no Deactivate button for self)
      await gov.openSidebarTab('Members & Roles');
      const selfSaRow = page.locator('tr', { hasText: saMemberNumber });
      await expect(selfSaRow.getByRole('button', { name: /^(Edit|திருத்து)$/ })).toBeVisible({ timeout: 10_000 });
      await expect(selfSaRow.getByRole('button', { name: 'Login & Roles' })).toBeVisible({ timeout: 10_000 });
      await expect(selfSaRow.getByRole('button', { name: /^(Deactivate|செயல்தவிர்)$/ })).toHaveCount(0);

      // Admin API endpoints succeed and self-update succeeds for super_admin
      const saApiResults = await page.evaluate(
        async ({ u, p, nextName }) => {
          const login = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: u, password: p }),
          });
          const { token } = await login.json();
          const headers = {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          };
          const [treasuryRes, auditRes, membersRes, streetsRes, profileRes] = await Promise.all([
            fetch('/api/treasury/overview', { headers }),
            fetch('/api/audit', { headers }),
            fetch('/api/members', { headers }),
            fetch('/api/streets', { headers }),
            fetch('/api/auth/profile', {
              method: 'PATCH',
              headers,
              body: JSON.stringify({ fullNameEn: nextName }),
            }),
          ]);
          const profileBody = await profileRes.json();
          const meRes = await fetch('/api/auth/me', { headers });
          const meBody = await meRes.json();
          return {
            treasury: treasuryRes.status,
            audit: auditRes.status,
            members: membersRes.status,
            streets: streetsRes.status,
            profileStatus: profileRes.status,
            profileOk: profileBody?.ok,
            updatedName: meBody?.member?.fullNameEn,
            roles: meBody?.user?.roles,
          };
        },
        { u: saUsername, p: saPassword, nextName: `E2E Super Admin Updated ${suffix}` }
      );

      expect(saApiResults.treasury).toBe(200);
      expect(saApiResults.audit).toBe(200);
      expect(saApiResults.members).toBe(200);
      expect(saApiResults.streets).toBe(200);
      expect(saApiResults.profileStatus).toBe(200);
      expect(saApiResults.profileOk).toBe(true);
      expect(saApiResults.updatedName).toBe(`E2E Super Admin Updated ${suffix}`);
      expect(saApiResults.roles).toContain('super_admin');

      await auth.signOut();
    } finally {
      if (saAccountId) {
        await db.delete(userAccounts).where(eq(userAccounts.id, saAccountId));
      }
      if (saMemberId) {
        await db.delete(memberRoles).where(eq(memberRoles.memberId, saMemberId));
        await db.delete(members).where(eq(members.id, saMemberId));
      }
    }
  });
});
