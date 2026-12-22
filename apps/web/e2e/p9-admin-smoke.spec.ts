/**
 * P9-4 flow 4: platform administration smoke. The seeded platform admin (credentials from the environment or the
 * git-ignored apps/core-api/.env.local, see support/admin-credentials.ts) lists organizations, suspends and
 * reactivates an organization created by this spec; an ordinary user gets the 403 page on /admin.
 * Skipped when no seeded admin is configured (`SEED_PLATFORM_ADMIN_*` empty).
 *
 * P11-4: platform roles must have 2FA. The spec first proves the admin area is locked (enrollment prompt + API
 * 403 TWO_FACTOR_REQUIRED) for the password-only admin, enrolls TOTP through the real endpoints with a test-side
 * generator (see support/admin-2fa.ts; no bypass exists) and removes it again in `afterAll`.
 */
import { expect, test } from '@playwright/test';

import { platformAdminCredentials } from './support/admin-credentials';
import { enrollAdminTotp, passwordSignIn, recoverEnrolledAdmin, type AdminSession } from './support/admin-2fa';
import { createOrganization, newUser, organizationId, registerAndVerify, uniqueSuffix } from './support/flows';

const admin = platformAdminCredentials();

test('ordinary user is shown the 403 page on /admin', async ({ page, request }) => {
  await registerAndVerify(page, request, newUser('Plain'));
  await page.goto('/admin');
  await expect(page.getByText('No access')).toBeVisible();
  await expect(page.getByText('Platform administration is only available to platform staff.')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Organizations' })).toHaveCount(0);
  const api = await page.request.get('/api/v1/admin/organizations');
  expect(api.status()).toBe(403);
});

test.describe('platform admin', () => {
  test.skip(
    !admin,
    'No seeded platform admin: set SEED_PLATFORM_ADMIN_EMAIL / SEED_PLATFORM_ADMIN_PASSWORD (then pnpm db:seed).',
  );
  let adminSession: AdminSession | undefined;

  test.afterAll(async ({ browser }) => {
    if (!adminSession) return;
    // the shared context of the test is gone: sign in again with the second factor, then remove 2FA
    const page = await (await browser.newContext()).newPage();
    const { twoFactor } = await passwordSignIn(page, admin!.email, admin!.password);
    if (twoFactor) await recoverEnrolledAdmin(page, admin!.password, adminSession.secret);
    await page.context().close();
  });

  test('lists organizations, suspends and reactivates an organization', async ({ browser, request }) => {
    const suffix = uniqueSuffix();
    const orgName = `Admin Target ${suffix}`;
    const slug = `admin-target-${suffix}`;

    const ownerPage = await (await browser.newContext()).newPage();
    await registerAndVerify(ownerPage, request, newUser('Target', suffix));
    await createOrganization(ownerPage, orgName, slug);
    const orgId = await organizationId(ownerPage, slug);

    const page = await (await browser.newContext()).newPage();

    await test.step('without 2FA the admin area is locked (prompt + API 403 TWO_FACTOR_REQUIRED)', async () => {
      const first = await passwordSignIn(page, admin!.email, admin!.password);
      if (first.twoFactor) await recoverEnrolledAdmin(page, admin!.password); // left over from a crashed run
      await page.goto('/admin');
      await expect(page.getByText('Two-factor authentication required')).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: 'Organizations' })).toHaveCount(0);
      const res = await page.request.get('/api/v1/admin/organizations');
      expect(res.status()).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('TWO_FACTOR_REQUIRED');
    });

    await test.step('admin enrolls TOTP and the admin area opens', async () => {
      adminSession = await enrollAdminTotp(page, admin!.password);
    });

    await test.step('admin opens /admin and finds the organization', async () => {
      await page.goto('/admin');
      await expect(page).toHaveURL(/\/admin\/organizations$/);
      await expect(page.getByRole('heading', { level: 1, name: 'Organizations' })).toBeVisible();
      await page.getByLabel('Search organizations').fill(slug);
      await page.getByLabel('Search organizations').press('Enter');
      const row = page.getByRole('row', { name: new RegExp(orgName) });
      await expect(row).toBeVisible();
      await expect(row).toContainText('active');
    });

    await test.step('admin suspends it with a reason', async () => {
      await page.getByRole('button', { name: `View ${orgName}` }).click();
      const drawer = page.getByRole('dialog', { name: orgName });
      await drawer.getByRole('button', { name: 'Suspend organization' }).click();
      const modal = page.getByRole('dialog', { name: `Suspend ${orgName}?` });
      await modal.getByLabel('Reason').fill('E2E suspension check');
      await modal.getByRole('button', { name: 'Suspend organization' }).click();
      await expect(page.getByText(`${orgName} was suspended.`)).toBeVisible();
      await expect(drawer.getByText(/— E2E suspension check/)).toBeVisible();
    });

    await test.step('the suspension is enforced at once for the organization members', async () => {
      const res = await ownerPage.request.get(`/api/v1/orgs/${orgId}`);
      expect(res.status()).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('ORGANIZATION_SUSPENDED');
    });

    await test.step('admin reactivates it', async () => {
      const drawer = page.getByRole('dialog', { name: orgName });
      await drawer.getByRole('button', { name: 'Reactivate organization' }).click();
      await page
        .getByRole('dialog', { name: `Reactivate ${orgName}?` })
        .getByRole('button', { name: 'Reactivate' })
        .click();
      await expect(page.getByText(`${orgName} was reactivated.`)).toBeVisible();
      await expect(drawer.getByRole('button', { name: 'Suspend organization' })).toBeVisible();
    });

    await test.step('members regain access', async () => {
      const res = await ownerPage.request.get(`/api/v1/orgs/${orgId}`);
      expect(res.status()).toBe(200);
      await ownerPage.goto(`/o/${slug}`);
      await expect(ownerPage.getByTestId('current-organization')).toHaveText(orgName);
    });
  });
});
