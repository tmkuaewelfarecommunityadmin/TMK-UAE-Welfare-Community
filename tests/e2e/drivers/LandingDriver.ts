import { expect, type Page } from '@playwright/test';

export class LandingDriver {
  constructor(readonly page: Page) {}

  async goto(): Promise<void> {
    await this.page.goto('/', { waitUntil: 'networkidle' });
    await expect(this.page.locator('header')).toBeVisible();
  }

  async setViewport(width: number, height: number): Promise<void> {
    await this.page.setViewportSize({ width, height });
  }

  async getHorizontalOverflowMetrics(): Promise<{
    innerWidth: number;
    docScrollWidth: number;
    bodyScrollWidth: number;
  }> {
    return this.page.evaluate(() => ({
      innerWidth: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
    }));
  }

  async assertFitsViewportWidth(contextLabel: string): Promise<void> {
    const metrics = await this.getHorizontalOverflowMetrics();
    expect(
      metrics.docScrollWidth,
      `${contextLabel}: documentElement.scrollWidth (${metrics.docScrollWidth}) exceeded innerWidth (${metrics.innerWidth})`
    ).toBeLessThanOrEqual(metrics.innerWidth);
    expect(
      metrics.bodyScrollWidth,
      `${contextLabel}: body.scrollWidth (${metrics.bodyScrollWidth}) exceeded innerWidth (${metrics.innerWidth})`
    ).toBeLessThanOrEqual(metrics.innerWidth);
  }

  async toggleLanguage(): Promise<void> {
    const langBtn = this.page
      .locator('header button:visible')
      .filter({ hasText: /^(த|EN)$/ })
      .first();
    await langBtn.click();
  }

  async openAssistanceTab(): Promise<void> {
    const tabBtn = this.page
      .locator('header button:visible')
      .filter({ hasText: /^(Assistance Request|உதவி கோரிக்கை)$/ })
      .first();
    await tabBtn.click();
    await expect(
      this.page.locator('h1').filter({ hasText: /Assistance Request|உதவி கோரிக்கை/ })
    ).toBeVisible();
  }

  async openTrackTab(): Promise<void> {
    const tabBtn = this.page
      .locator('header button:visible')
      .filter({ hasText: /^(Track Request|நிலை அறிக்கை)$/ })
      .first();
    await tabBtn.click();
    await expect(
      this.page.locator('h1').filter({ hasText: /Track Request|நிலை அறிக்கை/ })
    ).toBeVisible();
  }

  async openSignInView(): Promise<void> {
    const signInBtn = this.page
      .locator('header button[aria-label="Sign In"], header button[aria-label="உள்நுழைவு"]')
      .first();
    await signInBtn.click();
    await expect(this.page.locator('input[autocomplete="username"]')).toBeVisible();
  }

  async submitTrackerLookup(requestNumber: string, trackingToken: string): Promise<void> {
    await this.page.getByPlaceholder('REQ-202611-XXXXXX').fill(requestNumber);
    await this.page.getByPlaceholder('TRK-XXXXXXXXXXXXXXXXXXXXXXXX').fill(trackingToken);
    await this.page.locator('form button[type="submit"]').click();
  }
}
