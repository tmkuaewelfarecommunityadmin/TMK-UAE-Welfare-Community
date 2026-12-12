import { expect, test } from '@playwright/test';
import { LandingDriver } from '../drivers/LandingDriver';

test.describe('Landing Page & Public Workflows Spec', () => {
  test('fits viewport width with zero horizontal scrolling on mobile, tablet, and desktop in English and Tamil', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    const landing = new LandingDriver(page);
    await landing.goto();

    const viewports = [
      { name: 'mobile-375', width: 375, height: 812 },
      { name: 'tablet-768', width: 768, height: 1024 },
      { name: 'desktop-1440', width: 1440, height: 900 },
    ];

    for (const vp of viewports) {
      await landing.setViewport(vp.width, vp.height);
      await landing.assertFitsViewportWidth(`${vp.name}-en`);
    }

    // Switch to Tamil and re-verify across all viewports
    await landing.toggleLanguage();
    await expect(page.locator('html')).toHaveAttribute('lang', 'ta');

    for (const vp of viewports) {
      await landing.setViewport(vp.width, vp.height);
      await landing.assertFitsViewportWidth(`${vp.name}-ta`);
    }

    // Switch back to English cleanly
    await landing.toggleLanguage();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    expect(errors).toEqual([]);
  });

  test('public assistance request displays amount limit placeholder, simplified request types, and no human verification', async ({
    page,
  }) => {
    const landing = new LandingDriver(page);
    await landing.goto();
    await landing.setViewport(1280, 800);
    await landing.openAssistanceTab();
    await landing.assertFitsViewportWidth('public-assistance-desktop');

    // Placeholder (<= limit) & INR-only enforcement
    const amountInput = page.locator('input[type="number"]');
    await expect(amountInput).toBeVisible();
    await expect(amountInput).toHaveAttribute('placeholder', /Enter amount \(<= .+ INR\)/);
    await expect(page.locator('input[value="INR (Indian Rupee)"]')).toBeVisible();

    // Public assistance hides Normal / Urgent selector (defaults to normal) and omits committee % / verification
    await expect(page.getByRole('button', { name: 'Normal', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Urgent', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Emergency', exact: true })).toHaveCount(0);
    await expect(page.getByText(/Urgency|Request Type/i)).toHaveCount(0);
    await expect(page.getByText(/50%/)).toHaveCount(0);
    await expect(page.getByText(/Human Verification/i)).toHaveCount(0);
  });

  test('request tracker uses date and 6-digit sequence number without tracking tokens or leaking data', async ({
    page,
  }) => {
    const landing = new LandingDriver(page);
    await landing.goto();
    await landing.setViewport(375, 812);
    await landing.openTrackTab();
    await landing.assertFitsViewportWidth('track-mobile-375');
    await expect(page.getByText(/Private Tracking Token/i)).toHaveCount(0);

    await page.getByTestId('track-date-input').fill('2026-01-01');
    await page.getByTestId('track-sequence-input').fill('999999');
    await expect(page.getByTestId('track-composed-preview')).toHaveText('20260101999999');
    await page.locator('form button[type="submit"]').click();

    await expect(
      page.getByText(/No matching assistance request|Invalid|not found/i)
    ).toBeVisible({ timeout: 10_000 });
  });
});
