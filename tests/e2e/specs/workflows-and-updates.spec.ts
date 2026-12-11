import 'dotenv/config';
import { expect, test } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { db } from '../../../src/db/index.ts';
import { rateLimitBuckets } from '../../../src/db/schema.ts';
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
            requestNumber: 'REQ-202612-CONF01',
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
    // Beneficiary Full Name (English) is required -> fill the 3rd text input (requesterName, phone, benNameEn)
    await page.locator('form input[type="text"]').nth(2).fill('Beneficiary Confirmation');
    // Amount equal to admin-defined 25000 INR limit is accepted (<= limit)
    await page.locator('form input[type="number"]').fill('25000');
    const reasonSelect = page.locator('form select');
    const firstValidReason = await reasonSelect.locator('option').nth(1).getAttribute('value');
    if (firstValidReason) {
      await reasonSelect.selectOption(firstValidReason);
    }

    await page.locator('form button[type="submit"]').click();

    await expect(page.getByTestId('public-assistance-confirmation')).toBeVisible();
    await expect(page.getByTestId('public-receipt-number')).toHaveText('REQ-202612-CONF01');
    expect(capturedPublicPayload?.requestType).toBe('normal');
    expect(capturedPublicPayload?.requestedAmount).toBe(25000);
    // Submission form must be hidden while confirmation view is displayed
    await expect(page.locator('form input[type="number"]')).toHaveCount(0);

    // Transition to Request Tracker with prefilled request number
    await page.getByRole('button', { name: /Check Status in Request Tracker/i }).click();
    await expect(page.locator('input[placeholder="REQ-202611-XXXXXX"]')).toHaveValue(
      'REQ-202612-CONF01'
    );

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
    const asstReasonSelect = page.locator('form select').nth(1);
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
    await page.locator('form select').nth(1).selectOption('emergency');
    const comReasonSelect = page.locator('form select').nth(2);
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
    await expect(urgentCard.locator('audio')).toBeVisible({ timeout: 10_000 });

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
    const reasonSelect = page.locator('form select');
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
      await page.locator('form select').selectOption(firstValidReason);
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
});
