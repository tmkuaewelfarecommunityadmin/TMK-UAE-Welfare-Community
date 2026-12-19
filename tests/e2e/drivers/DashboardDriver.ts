import { expect, type Page } from '@playwright/test';

export class DashboardDriver {
  constructor(readonly page: Page) {}

  async waitForLoaded(): Promise<void> {
    await expect(this.page.getByText('Amount in Hand (INR)')).toBeVisible({ timeout: 15_000 });
    await expect(this.page.getByText('Amount in Hand (AED)')).toBeVisible();
    await expect(this.page.getByText('Amount Released')).toBeVisible();
  }

  async selectPeriod(period: 'All Time' | 'Yearly' | 'Monthly'): Promise<void> {
    const group = this.page.getByRole('group', { name: 'Dashboard time period' });
    await group.getByRole('button', { name: period }).click();
    await expect(this.page.getByText('Amount in Hand (INR)')).toBeVisible();
  }

  async assertSupportRequestsDoughnutRendered(): Promise<void> {
    const chartSection = this.page
      .locator('section')
      .filter({ hasText: 'Support Requests' })
      .filter({ hasText: 'Total Requests' })
      .first();
    await expect(chartSection).toBeVisible();
    await expect(chartSection.locator('svg.recharts-surface')).toBeVisible();
    await expect(chartSection.getByText('Approved', { exact: true })).toBeVisible();
    await expect(chartSection.getByText('Rejected', { exact: true })).toBeVisible();
    await expect(chartSection.getByText('Pending Review', { exact: true })).toBeVisible();
  }

  async assertFundDetailsAndTrendsRendered(): Promise<void> {
    await expect(this.page.getByText('Fund & Community Details')).toBeVisible();
    await expect(this.page.getByText('Active Members')).toBeVisible();
    await expect(this.page.getByText('Open Member Dues')).toBeVisible();
    await expect(
      this.page.getByText(/Contribution Trends/)
    ).toBeVisible();
  }

  async assertFundsChartRendered(): Promise<void> {
    const fundsSection = this.page.getByTestId('funds-overview-chart');
    await expect(fundsSection).toBeVisible();
    await expect(fundsSection.getByText(/Funds Overview/)).toBeVisible();
    const inrBtn = fundsSection.getByTestId('funds-currency-inr');
    const aedBtn = fundsSection.getByTestId('funds-currency-aed');
    await expect(inrBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(fundsSection.getByText('INR Funds')).toBeVisible();
    await expect(fundsSection.locator('svg.recharts-surface').first()).toBeVisible({
      timeout: 10_000,
    });
    await aedBtn.click();
    await expect(aedBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(fundsSection.getByText('AED Funds')).toBeVisible();
    await expect(fundsSection.locator('svg.recharts-surface').first()).toBeVisible({
      timeout: 10_000,
    });
    await inrBtn.click();
    await expect(inrBtn).toHaveAttribute('aria-pressed', 'true');
  }
}
