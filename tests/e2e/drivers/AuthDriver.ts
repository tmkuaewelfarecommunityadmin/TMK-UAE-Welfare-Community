import { expect, type Page } from '@playwright/test';
import { LandingDriver } from './LandingDriver';

export class AuthDriver {
  readonly landing: LandingDriver;

  constructor(readonly page: Page) {
    this.landing = new LandingDriver(page);
  }

  async signInWithUsername(username: string, password: string): Promise<void> {
    await this.landing.goto();
    await this.landing.openSignInView();
    await this.page.locator('input[autocomplete="username"]').fill(username);
    await this.page.locator('input[autocomplete="current-password"]').fill(password);
    await this.page.locator('form button[type="submit"]').click();
  }

  async expectAuthenticatedDashboard(): Promise<void> {
    await expect(
      this.page.locator('h1').filter({ hasText: /^(Dashboard|முகப்பு பலகை)$/ })
    ).toBeVisible({ timeout: 15_000 });
  }

  async signOut(): Promise<void> {
    const signOutBtn = this.page
      .locator('aside button:visible')
      .filter({ hasText: /^(Sign Out|வெளியேறு)$/ })
      .first();
    await signOutBtn.click();
    await expect(
      this.page.locator('header button[aria-label="Sign In"], header button[aria-label="உள்நுழைவு"]')
    ).toBeVisible();
  }
}
