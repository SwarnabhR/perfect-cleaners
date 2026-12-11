/**
 * AuthBottomSheet tests — the inline sign-in sheet that appears when an
 * unauthenticated visitor clicks "Sign Up / Log In" on the homepage hero.
 *
 * (The old /book and /subscribe triggers were removed along with those
 * routes — the sheet's only current trigger is Hero.tsx on `/`.)
 *
 * All tests run unauthenticated.
 */
import { test, expect } from '@playwright/test';

test.use({ storageState: { cookies: [], origins: [] } });

test.describe('AuthBottomSheet — Homepage hero', () => {

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('load');
  });

  test('"Sign Up / Log In" CTA is visible when unauthenticated', async ({ page }) => {
    await expect(page.locator('button:has-text("Sign Up / Log In")')).toBeVisible();
  });

  test('clicking "Sign Up / Log In" opens the auth sheet', async ({ page }) => {
    await page.click('button:has-text("Sign Up / Log In")');
    await expect(page.locator('[role="dialog"][aria-label="Sign in to continue"]')).toBeVisible({ timeout: 5_000 });
    await expect(page.locator('h2', { hasText: 'Sign in.' })).toBeVisible();
  });

  test('auth sheet shows [ACCOUNT] / SIGN IN eyebrow', async ({ page }) => {
    await page.click('button:has-text("Sign Up / Log In")');
    await expect(page.locator('text="[ACCOUNT] / SIGN IN"')).toBeVisible({ timeout: 5_000 });
  });

  test('auth sheet has login, password and Google options', async ({ page }) => {
    await page.click('button:has-text("Sign Up / Log In")');
    const dialog = page.locator('[role="dialog"][aria-label="Sign in to continue"]');
    await expect(dialog.locator('input[autocomplete="username"]')).toBeVisible({ timeout: 5_000 });
    await expect(dialog.locator('input[type="password"]')).toBeVisible();
    await expect(dialog.locator('button', { hasText: 'Continue with Google' })).toBeVisible();
  });

  test('auth sheet Sign In button is disabled with empty fields', async ({ page }) => {
    await page.click('button:has-text("Sign Up / Log In")');
    const sendBtn = page.locator('[role="dialog"][aria-label="Sign in to continue"] button[type="submit"]');
    await expect(sendBtn).toBeDisabled({ timeout: 5_000 });
  });

  // The dialog never unmounts or gets visibility:hidden when closed — at
  // desktop viewport width (isDesktop=true in the component) it's purely a
  // CSS opacity/pointer-events fade (AuthBottomSheet.tsx), which Playwright's
  // toBeVisible() does not treat as "not visible" (it ignores opacity).
  // Assert on the computed opacity instead.

  test('auth sheet closes via close button', async ({ page }) => {
    await page.click('button:has-text("Sign Up / Log In")');
    const dialog = page.locator('[role="dialog"][aria-label="Sign in to continue"]');
    await expect(dialog).toBeVisible({ timeout: 5_000 });
    await page.click('button[aria-label="Close"]');
    await expect(dialog).toHaveCSS('opacity', '0', { timeout: 3_000 });
  });

  test('auth sheet closes via Escape key', async ({ page }) => {
    await page.click('button:has-text("Sign Up / Log In")');
    const dialog = page.locator('[role="dialog"][aria-label="Sign in to continue"]');
    await expect(dialog).toBeVisible({ timeout: 5_000 });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCSS('opacity', '0', { timeout: 3_000 });
  });

  test('auth sheet closes via backdrop click', async ({ page }) => {
    await page.click('button:has-text("Sign Up / Log In")');
    const dialog = page.locator('[role="dialog"][aria-label="Sign in to continue"]');
    await expect(dialog).toBeVisible({ timeout: 5_000 });
    // Click the backdrop (the blurred overlay behind the sheet)
    await page.mouse.click(10, 10);
    await expect(dialog).toHaveCSS('opacity', '0', { timeout: 3_000 });
  });

  test('auth sheet switches to create-account mode', async ({ page }) => {
    await page.click('button:has-text("Sign Up / Log In")');
    const dialog = page.locator('[role="dialog"][aria-label="Sign in to continue"]');
    await dialog.locator('button:has-text("Create an account")').click();
    await expect(dialog.locator('h2', { hasText: 'Create your account.' })).toBeVisible();
    await expect(dialog.locator('input[type="email"]')).toBeVisible();
  });

});

// ── AuthBottomSheet credentials step ──────────────────────────────────────────

test.describe('AuthBottomSheet — credentials step', () => {

  test('filling both fields enables Sign In', async ({ page }) => {
    await page.goto('/');
    await page.click('button:has-text("Sign Up / Log In")');
    const dialog = page.locator('[role="dialog"][aria-label="Sign in to continue"]');
    await dialog.locator('input[autocomplete="username"]').fill('someone@example.com');
    await dialog.locator('input[type="password"]').fill('secret123');
    await expect(dialog.locator('button[type="submit"]')).toBeEnabled();
  });

  test('profile step is not shown before sign-in', async ({ page }) => {
    await page.goto('/');
    await page.click('button:has-text("Sign Up / Log In")');
    await expect(page.locator('h2', { hasText: 'Sign in.' })).toBeVisible({ timeout: 5_000 });
    await expect(page.locator('text=One last step.')).not.toBeVisible();
  });

});
