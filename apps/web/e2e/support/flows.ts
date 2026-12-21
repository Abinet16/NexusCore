/** Shared UI flows for the Phase 9 critical-flow specs (each spec still creates its own unique users and orgs). */
import { randomUUID } from 'node:crypto';

import { type APIRequestContext, expect, type Page } from '@playwright/test';

import { waitForEmailLink } from './mailpit';

export const PASSWORD = 'correct-horse-battery-staple';

export interface TestUser {
  name: string;
  email: string;
}

/** Unique id fragment for names, emails and slugs. */
export const uniqueSuffix = (): string => randomUUID().slice(0, 8);

export function newUser(prefix: string, suffix = uniqueSuffix()): TestUser {
  return { name: `${prefix} ${suffix}`, email: `${prefix.toLowerCase()}-${suffix}@example.test` };
}

/** Registers through the form and waits for the “check your inbox” screen. */
export async function register(page: Page, user: TestUser): Promise<void> {
  await page.goto('/register');
  await page.getByLabel('Full name').fill(user.name);
  await page.getByLabel('Work email').fill(user.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Check your inbox')).toBeVisible();
}

/** Opens the verification link from Mailpit in `page` (Better Auth verifies and signs the user in). */
export async function verifyEmail(page: Page, request: APIRequestContext, email: string): Promise<void> {
  const link = await waitForEmailLink(request, email, /verify your email/i);
  await page.goto(link.toString());
  await expect(page.getByText('Email verified')).toBeVisible();
}

/** Register + verify; the page ends up signed in. */
export async function registerAndVerify(page: Page, request: APIRequestContext, user: TestUser): Promise<void> {
  await register(page, user);
  await verifyEmail(page, request, user.email);
}

/** Signs in through the login form with the shared test password. */
export async function signIn(page: Page, email: string, password = PASSWORD): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/(select-organization|o\/[^/]+|admin.*)$/);
}

/** From the verified screen: continue, create an organization and land in its workspace. Returns the slug. */
export async function createOrganization(page: Page, name: string, slug: string): Promise<void> {
  await page.goto('/select-organization');
  await page.getByLabel('Organization name').fill(name);
  await page.getByRole('button', { name: 'Create organization' }).click();
  await expect(page).toHaveURL(new RegExp(`/o/${slug}$`));
}

/** Resolves the organization id for `slug` from the caller's memberships (same-origin API, session cookie). */
export async function organizationId(page: Page, slug: string): Promise<string> {
  const res = await page.request.get('/api/v1/me/organizations');
  expect(res.status()).toBe(200);
  const { data } = (await res.json()) as { data: { id: string; slug: string }[] };
  const org = data.find((o) => o.slug === slug);
  expect(org, `organization ${slug} in /me/organizations`).toBeTruthy();
  return org!.id;
}
