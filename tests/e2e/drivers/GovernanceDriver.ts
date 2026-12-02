import { expect, type Page } from '@playwright/test';

export class GovernanceDriver {
  constructor(readonly page: Page) {}

  async openSidebarTab(label: string): Promise<void> {
    const navBtn = this.page
      .locator('aside nav button:visible')
      .filter({ hasText: label })
      .first();
    await navBtn.click();
  }

  async assertSsoBannerVisible(): Promise<void> {
    await expect(
      this.page.getByText(
        'Approval and non-member role actions are enabled only when signed in with Google SSO. Standard member submissions remain active.'
      )
    ).toBeVisible();
    await expect(
      this.page.getByRole('button', { name: 'Continue with Google' })
    ).toBeVisible();
  }

  async assertNoHorizontalOverflow(label: string): Promise<void> {
    const { innerWidth, docScrollWidth } = await this.page.evaluate(() => ({
      innerWidth: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
    }));
    expect(
      docScrollWidth,
      `${label}: docScrollWidth (${docScrollWidth}) exceeded innerWidth (${innerWidth})`
    ).toBeLessThanOrEqual(innerWidth);
  }
}
