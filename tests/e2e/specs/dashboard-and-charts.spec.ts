import { expect, test } from '@playwright/test';
import { AuthDriver } from '../drivers/AuthDriver';
import { DashboardDriver } from '../drivers/DashboardDriver';
import { GovernanceDriver } from '../drivers/GovernanceDriver';

const ADMIN_USER = process.env.E2E_ADMIN_USERNAME || '';
const ADMIN_PASS = process.env.E2E_ADMIN_PASSWORD || '';

test.describe('Dashboard KPIs & Support Requests Doughnut Chart Spec', () => {
  test('renders Amount in Hand, Amount Released, Support Requests Doughnut Chart, and period filters cleanly', async ({
    page,
  }) => {
    expect(ADMIN_USER).toBeTruthy();
    expect(ADMIN_PASS).toBeTruthy();

    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    const auth = new AuthDriver(page);
    const dashboard = new DashboardDriver(page);
    const gov = new GovernanceDriver(page);

    await page.setViewportSize({ width: 1440, height: 900 });
    await auth.signInWithUsername(ADMIN_USER, ADMIN_PASS);
    await auth.expectAuthenticatedDashboard();

    await dashboard.waitForLoaded();
    await dashboard.assertSupportRequestsDoughnutRendered();
    await dashboard.assertFundDetailsAndTrendsRendered();
    await dashboard.assertFundsChartRendered();
    await gov.assertNoHorizontalOverflow('dashboard-all-time');

    // Switch through Yearly and Monthly period filters
    await dashboard.selectPeriod('Yearly');
    await expect(page.getByLabel('Select year')).toBeVisible();
    await dashboard.assertSupportRequestsDoughnutRendered();
    await dashboard.assertFundsChartRendered();
    await gov.assertNoHorizontalOverflow('dashboard-yearly');

    await dashboard.selectPeriod('Monthly');
    await expect(page.getByLabel('Select month')).toBeVisible();
    await dashboard.assertSupportRequestsDoughnutRendered();
    await dashboard.assertFundsChartRendered();
    await gov.assertNoHorizontalOverflow('dashboard-monthly');

    await dashboard.selectPeriod('All Time');
    await dashboard.assertSupportRequestsDoughnutRendered();
    await dashboard.assertFundsChartRendered();
    await auth.signOut();

    expect(errors).toEqual([]);
  });
});
