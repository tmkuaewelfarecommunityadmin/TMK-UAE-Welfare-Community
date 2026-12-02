import { expect, test } from '@playwright/test';
import { AuthDriver } from '../drivers/AuthDriver';
import { GovernanceDriver } from '../drivers/GovernanceDriver';

const ADMIN_USER = process.env.E2E_ADMIN_USERNAME || 'admin';
const ADMIN_PASS = process.env.E2E_ADMIN_PASSWORD || 'admin@54321';

test.describe('Authentication & SSO Governance Enforcement Spec', () => {
  test('rejects invalid credentials with an accessible alert', async ({ page }) => {
    const auth = new AuthDriver(page);
    await auth.signInWithUsername(ADMIN_USER, 'WrongPassword!123');
    await expect(page.getByRole('alert')).toBeVisible({ timeout: 10_000 });
  });

  test('password login signs in, enforces Google SSO for privileged mutations across modules, and signs out', async ({
    page,
  }) => {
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
    const apiStatus = await page.evaluate(async () => {
      const loginRes = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'admin@54321' }),
      });
      const loginJson = await loginRes.json();
      const ssoCheck = await fetch('/api/admin/streets', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${loginJson.token}`,
        },
        body: JSON.stringify({ nameEn: 'Unauthorized', nameTa: 'சோதனை' }),
      });
      const ssoJson = await ssoCheck.json();
      return { status: ssoCheck.status, code: ssoJson.code };
    });
    expect(apiStatus).toEqual({ status: 403, code: 'SSO_REQUIRED' });

    await auth.signOut();
    expect(errors).toEqual([]);
  });
});
