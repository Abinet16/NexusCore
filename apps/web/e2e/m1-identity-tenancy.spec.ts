/**
 * Milestone M1 (docs/DEVELOPMENT-ROADMAP.md §3) through the real UI and the real services:
 * register → verification email (Mailpit) → verify → login → create organization → workspace → logout.
 */
import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { waitForEmailLink } from './support/mailpit';

const PASSWORD = 'correct-horse-battery-staple';

test('M1: register → verify email → login → create organization → workspace → logout', async ({
  page,
  browser,
  request,
  baseURL,
}) => {
  const suffix = randomUUID().slice(0, 8);
  const email = `m1-e2e-${suffix}@example.test`;
  const orgName = `E2E Org ${suffix}`;
  const expectedSlug = `e2e-org-${suffix}`;

  await test.step('protected pages redirect anonymous visitors to login', async () => {
    await page.goto('/select-organization');
    await expect(page).toHaveURL(/\/login\?next=%2Fselect-organization$/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });

  await test.step('register', async () => {
    await page.getByRole('link', { name: 'Create an account' }).click();
    await expect(page).toHaveURL(/\/register$/);
    await page.getByLabel('Full name').fill('Milestone One');
    await page.getByLabel('Work email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByLabel('Confirm password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(/\/verify-email\?email=/);
    await expect(page.getByText('Check your inbox')).toBeVisible();
    await expect(page.getByText(email)).toBeVisible();
  });

  await test.step('signing in before verification is refused', async () => {
    await page.goto('/login');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'verify your email address' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Resend verification email' })).toBeVisible();
  });

  const link = await test.step('verification email delivered by the worker', async () =>
    waitForEmailLink(request, email, /verify your email/i));
  expect(link.origin).toBe(new URL(baseURL!).origin);
  expect(link.pathname).toBe('/api/auth/verify-email');

  await test.step('open the verification link (e.g. on another device)', async () => {
    const context = await browser.newContext();
    const other = await context.newPage();
    await other.goto(link.toString());
    await expect(other).toHaveURL(/\/verify-email\?status=verified$/);
    await expect(other.getByText('Email verified')).toBeVisible();
    await context.close();
  });

  await test.step('login → organization picker (no organizations yet)', async () => {
    await page.goto('/login?next=%2Fselect-organization');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/select-organization$/);
    await expect(page.getByText('You are not a member of any organization yet')).toBeVisible();
  });

  await test.step('create organization → workspace', async () => {
    await page.getByLabel('Organization name').fill(orgName);
    await page.getByRole('button', { name: 'Create organization' }).click();
    await expect(page).toHaveURL(new RegExp(`/o/${expectedSlug}$`));
    await expect(page.getByTestId('current-organization')).toHaveText(orgName);
    await expect(page.getByRole('heading', { name: orgName })).toBeVisible();
    await expect(page.getByTestId('organization-status')).toHaveText('active');
    await expect(page.getByText('Owner', { exact: true })).toBeVisible();
  });

  await test.step('organization picker lists the new organization; switcher works', async () => {
    await page.getByRole('button', { name: 'Switch organization' }).click();
    await page.getByRole('menuitem', { name: 'All organizations' }).click();
    await expect(page).toHaveURL(/\/select-organization$/);
    await page.getByRole('link', { name: `Open ${orgName}` }).click();
    await expect(page).toHaveURL(new RegExp(`/o/${expectedSlug}$`));
  });

  await test.step('logout ends the session', async () => {
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto(`/o/${expectedSlug}`);
    await expect(page).toHaveURL(new RegExp(`/login\\?next=%2Fo%2F${expectedSlug}$`));
    const me = await page.request.get('/api/v1/me');
    expect(me.status()).toBe(401);
  });

  await test.step('login again returns to the last workspace', async () => {
    await page.goto('/login');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(new RegExp(`/o/${expectedSlug}$`));
  });
});
