import { expect, test } from '@playwright/test';
import { AuthDriver } from '../drivers/AuthDriver';
import { GovernanceDriver } from '../drivers/GovernanceDriver';

const ADMIN_USER = process.env.E2E_ADMIN_USERNAME || '';
const ADMIN_PASS = process.env.E2E_ADMIN_PASSWORD || '';

test.describe('Authentication & SSO Governance Enforcement Spec', () => {
  test('rejects invalid credentials with an accessible alert', async ({ page }) => {
    expect(ADMIN_USER).toBeTruthy();
    const auth = new AuthDriver(page);
    await auth.signInWithUsername(ADMIN_USER, 'WrongPassword!123');
    await expect(page.getByRole('alert')).toBeVisible({ timeout: 10_000 });
  });

  test('password login signs in, enforces Google SSO for privileged mutations across modules, and signs out', async ({
    page,
  }) => {
    expect(ADMIN_USER).toBeTruthy();
    expect(ADMIN_PASS).toBeTruthy();

    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    const auth = new AuthDriver(page);
    const gov = new GovernanceDriver(page);

    await page.setViewportSize({ width: 1280, height: 800 });
    await auth.signInWithUsername(ADMIN_USER, ADMIN_PASS);
    await auth.expectAuthenticatedDashboard();

    // Contributions: SSO banner visible, member self-submission still allowed, Generate Dues hidden
    await gov.openSidebarTab('Contributions');
    await gov.assertSsoBannerVisible();
    await expect(page.getByRole('button', { name: 'Submit Contribution' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Record Member Collection' })).toHaveCount(0);
    await gov.assertNoHorizontalOverflow('contributions');

    // Assistance: SSO banner visible, Manage Reasons hidden, New Assistance Request still active
    await gov.openSidebarTab('Assistance');
    await gov.assertSsoBannerVisible();
    await expect(page.getByRole('button', { name: 'New Assistance Request' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Manage Reasons' })).toHaveCount(0);
    await gov.assertNoHorizontalOverflow('assistance');

    // Treasury: SSO banner visible, Record Inflow / Expense hidden
    await gov.openSidebarTab('Treasury');
    await gov.assertSsoBannerVisible();
    await expect(page.getByRole('button', { name: 'Record Inflow / Expense' })).toHaveCount(0);
    await gov.assertNoHorizontalOverflow('treasury');

    // Members & Roles: SSO banner visible, Add Member hidden
    await gov.openSidebarTab('Members & Roles');
    await gov.assertSsoBannerVisible();
    await expect(page.getByRole('button', { name: 'Add Member' })).toHaveCount(0);
    await gov.assertNoHorizontalOverflow('members');

    // Landing Page Designer: SSO banner visible, Save disabled
    await gov.openSidebarTab('Landing Page');
    await gov.assertSsoBannerVisible();
    await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
    await gov.assertNoHorizontalOverflow('landing-designer');

    // Manage Streets: SSO banner visible, Add Street disabled
    await gov.openSidebarTab('Manage Streets');
    await gov.assertSsoBannerVisible();
    await expect(page.getByRole('button', { name: 'Add Street' })).toBeDisabled();
    await gov.assertNoHorizontalOverflow('manage-streets');

    // API-level enforcement check via browser fetch using active memory token check
    const securityChecks = await page.evaluate(
      async ({ user, pass }) => {
        const loginRes = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: user, password: pass }),
        });
        const loginJson = await loginRes.json();

        // 1. Privileged mutation still requires SSO
        const ssoCheck = await fetch('/api/admin/streets', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${loginJson.token}`,
          },
          body: JSON.stringify({ nameEn: 'Unauthorized', nameTa: 'சோதனை' }),
        });
        const ssoJson = await ssoCheck.json();

        // 2. SEC-005: change-password without currentPassword must fail with 400/401
        const badPwdChange = await fetch('/api/auth/change-password', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${loginJson.token}`,
          },
          body: JSON.stringify({
            currentPassword: 'WrongCurrentPassword!',
            newPassword: 'NewStrongPassword!99',
          }),
        });

        // 3. SEC-007: Non-UUID route params return 400 cleanly instead of 500
        const badUuidAtt = await fetch('/api/attachments/not-a-valid-uuid', {
          headers: { Authorization: `Bearer ${loginJson.token}` },
        });

        // 4. SEC-004: Invalid reset token returns 400
        const badReset = await fetch('/api/auth/reset-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: user,
            resetToken: 'RST-INVALIDTOKEN1234',
            newPassword: 'NewStrongPassword!99',
          }),
        });

        // 5. SEC-009: Security headers present on health endpoint
        const healthRes = await fetch('/api/health');

        return {
          sso: { status: ssoCheck.status, code: ssoJson.code },
          badPwdChangeStatus: badPwdChange.status,
          badUuidAttStatus: badUuidAtt.status,
          badResetStatus: badReset.status,
          nosniff: healthRes.headers.get('x-content-type-options'),
          referrerPolicy: healthRes.headers.get('referrer-policy'),
          coop: healthRes.headers.get('cross-origin-opener-policy'),
        };
      },
      { user: ADMIN_USER, pass: ADMIN_PASS }
    );
    expect(securityChecks.sso).toEqual({ status: 403, code: 'SSO_REQUIRED' });
    expect(securityChecks.badPwdChangeStatus).toBe(401);
    expect(securityChecks.badUuidAttStatus).toBe(400);
    expect(securityChecks.badResetStatus).toBe(400);
    expect(securityChecks.nosniff).toBe('nosniff');
    expect(securityChecks.referrerPolicy).toBe('strict-origin-when-cross-origin');
    expect(securityChecks.coop).toBe('same-origin-allow-popups');

    // SEC-009: Cross-origin state-changing API requests are blocked (403)
    const crossOriginRes = await page.request.post('/api/auth/forgot-password', {
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      data: { identifier: 'nonexistent-check' },
    });
    expect(crossOriginRes.status()).toBe(403);

    await auth.signOut();
    expect(errors).toEqual([]);
  });
});
