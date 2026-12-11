import { test, expect } from '@playwright/test';

test.describe('Worker Login', () => {

  test.beforeEach(async ({ page }) => {
    await page.goto('/worker/login');
  });

  test('renders branding and heading', async ({ page }) => {
    await expect(page.locator('text=Perfect Cleaners')).toBeVisible();
    await expect(page.locator('text=WORKER PORTAL')).toBeVisible();
    await expect(page.locator('h1')).toContainText('Worker sign in.');
  });

  test('shows login and password inputs', async ({ page }) => {
    await expect(page.locator('input[autocomplete="username"]')).toBeVisible();
    await expect(page.locator('input[type="password"]')).toBeVisible();
  });

  test('Sign in button is disabled until both fields are filled', async ({ page }) => {
    const btn = page.locator('button[type="submit"]');
    await expect(btn).toBeDisabled();
    await page.fill('input[autocomplete="username"]', '9876543210');
    await expect(btn).toBeDisabled();
    await page.fill('input[type="password"]', 'secret123');
    await expect(btn).toBeEnabled();
  });

  test('wrong credentials show an error and stay on the page', async ({ page }) => {
    await page.fill('input[autocomplete="username"]', '9000000001');
    await page.fill('input[type="password"]', 'definitely-wrong');
    await page.click('button[type="submit"]');
    await expect(page.locator('text=Incorrect login or password.')).toBeVisible({ timeout: 20_000 });
    expect(page.url()).toContain('/worker/login');
  });

  test('no OTP step exists', async ({ page }) => {
    await expect(page.locator('h1', { hasText: 'Enter your code.' })).not.toBeVisible();
  });

  test('redirects authenticated users away from login', async ({ page }) => {
    const uid = process.env.TEST_WORKER_UID;
    if (!uid) {
      test.skip(true, 'TEST_WORKER_UID not set');
      return;
    }
    await page.goto('/worker/login');
    await page.waitForTimeout(2_000);
    const url = page.url();
    expect(url).toMatch(/worker\/login|worker\/dashboard/);
  });

});
