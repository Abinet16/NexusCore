/**
 * Milestone M2 “Team & RBAC” (docs/DEVELOPMENT-ROADMAP.md §3) through the real UI and the real services:
 * owner invites → invitation email (Mailpit) → invitee registers + verifies from the invitation → accepts →
 * owner assigns a custom role with limited permissions → the invitee's UI is gated accordingly and a
 * forbidden action is refused by the API → owner removes the member → the invitee loses access.
 */
import { randomUUID } from 'node:crypto';

import { type APIRequestContext, expect, type Locator, type Page, test } from '@playwright/test';

import { waitForEmailLink } from './support/mailpit';

const PASSWORD = 'correct-horse-battery-staple';

/** Fills and submits the registration form on the current `/register` page. */
async function submitRegistration(page: Page, name: string, email: string) {
  await page.getByLabel('Full name').fill(name);
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Check your inbox')).toBeVisible();
}

/** Opens the verification link from Mailpit in `page` (Better Auth verifies and signs the user in). */
async function verifyEmail(page: Page, request: APIRequestContext, email: string) {
  const link = await waitForEmailLink(request, email, /verify your email/i);
  await page.goto(link.toString());
  await expect(page.getByText('Email verified')).toBeVisible();
}

/** Picks `option` in the Ant Design select labelled `label` inside `scope`. */
async function choose(page: Page, scope: Locator, label: string, option: string) {
  await scope.getByLabel(label, { exact: true }).click();
  await page.locator(`.ant-select-item-option[title="${option}"]`).click();
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });

test('M2: invite → accept → custom role → permission-gated UI and API → remove → access lost', async ({
  browser,
  request,
}) => {
  const suffix = randomUUID().slice(0, 8);
  const ownerName = `Owner ${suffix}`;
  const ownerEmail = `m2-owner-${suffix}@example.test`;
  const inviteeName = `Invitee ${suffix}`;
  const inviteeEmail = `m2-invitee-${suffix}@example.test`;
  const orgName = `M2 Org ${suffix}`;
  const slug = `m2-org-${suffix}`;
  const roleName = `Support ${suffix}`;

  const ownerContext = await browser.newContext();
  const inviteeContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  const invitee = await inviteeContext.newPage();

  await test.step('owner registers, verifies and creates an organization', async () => {
    await owner.goto('/register');
    await submitRegistration(owner, ownerName, ownerEmail);
    await verifyEmail(owner, request, ownerEmail);
    await owner.getByRole('link', { name: 'Continue' }).click();
    await expect(owner).toHaveURL(/\/select-organization$/);
    await owner.getByLabel('Organization name').fill(orgName);
    await owner.getByRole('button', { name: 'Create organization' }).click();
    await expect(owner).toHaveURL(new RegExp(`/o/${slug}$`));
    for (const entry of ['Overview', 'Members', 'Invitations', 'Roles & permissions']) {
      await expect(nav(owner).getByRole('link', { name: entry })).toBeVisible();
    }
  });

  await test.step('owner starts the Starter trial (custom roles need flag.custom_roles, not in Free)', async () => {
    // Phase 5: no billing UI yet (P5-7) — use the same-origin billing API with the owner's session
    const plans = await owner.request.get('/api/v1/public/plans?currency=USD');
    expect(plans.status()).toBe(200);
    const starter = ((await plans.json()) as { data: { key: string; prices: { id: string }[] }[] }).data.find(
      (p) => p.key === 'starter',
    );
    const orgs = await owner.request.get('/api/v1/me/organizations');
    const orgId = ((await orgs.json()) as { data: { id: string; slug: string }[] }).data.find(
      (o) => o.slug === slug,
    )!.id;
    await expect(async () => {
      const trial = await owner.request.post(`/api/v1/orgs/${orgId}/billing/subscription/trial`, {
        data: { planPriceId: starter!.prices[0]!.id },
      });
      expect(trial.status()).toBe(201);
    }).toPass({ timeout: 20_000 });
  });

  await test.step('owner creates a custom role with limited permissions', async () => {
    await nav(owner).getByRole('link', { name: 'Roles & permissions' }).click();
    await expect(owner).toHaveURL(new RegExp(`/o/${slug}/roles$`));
    await expect(owner.getByRole('button', { name: 'View role Owner' })).toBeVisible();
    await owner.getByRole('button', { name: 'Create role' }).click();
    const drawer = owner.getByRole('dialog');
    await drawer.getByLabel('Name').fill(roleName);
    await expect(drawer.getByLabel('Key')).toHaveValue(`support-${suffix}`);
    for (const key of ['organization.read', 'members.read', 'members.create', 'roles.read']) {
      await drawer.getByRole('checkbox', { name: key, exact: true }).check();
    }
    await drawer.getByRole('button', { name: 'Create role' }).click();
    await expect(owner.getByText(`Role “${roleName}” created.`)).toBeVisible();
    await expect(owner.getByRole('button', { name: `Edit role ${roleName}` })).toBeVisible();
  });

  await test.step('owner invites the new member (member role)', async () => {
    await nav(owner).getByRole('link', { name: 'Invitations' }).click();
    await owner.getByRole('button', { name: 'Invite member' }).click();
    const dialog = owner.getByRole('dialog');
    await dialog.getByLabel('Email').fill(inviteeEmail);
    await expect(dialog.getByText('Member', { exact: true })).toBeVisible(); // default role
    await dialog.getByRole('button', { name: 'Send invitation' }).click();
    await expect(owner.getByText(`Invitation sent to ${inviteeEmail}.`)).toBeVisible();
    await expect(owner.getByRole('row', { name: new RegExp(inviteeEmail) })).toContainText('pending');
  });

  const inviteLink = await test.step('invitation email delivered by the worker', async () =>
    waitForEmailLink(request, inviteeEmail, /invited you to join/i));
  expect(inviteLink.pathname).toMatch(/^\/invitations\/[A-Za-z0-9_-]{20,}$/);
  const invitePath = inviteLink.pathname;

  await test.step('invitee opens the invitation, registers and verifies from it', async () => {
    await invitee.goto(inviteLink.toString());
    await expect(invitee.getByRole('heading', { name: `Join ${orgName}` })).toBeVisible();
    await expect(invitee.getByText(`${ownerName} invited you`)).toBeVisible();
    await invitee.getByRole('link', { name: 'Create an account' }).click();
    await expect(invitee).toHaveURL(/\/register\?next=%2Finvitations%2F/);
    await submitRegistration(invitee, inviteeName, inviteeEmail);
    await verifyEmail(invitee, request, inviteeEmail);
    await expect(invitee).toHaveURL(/\/verify-email\?status=verified&next=%2Finvitations%2F/);
    await invitee.getByRole('link', { name: 'Continue' }).click();
    await expect(invitee).toHaveURL(new RegExp(`${invitePath}$`));
  });

  await test.step('invitee accepts and lands in the workspace with member access', async () => {
    await expect(invitee.getByText(`Signed in as ${inviteeName}`)).toBeVisible();
    await invitee.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(invitee).toHaveURL(new RegExp(`/o/${slug}$`));
    await expect(invitee.getByTestId('current-organization')).toHaveText(orgName);
    await expect(nav(invitee).getByRole('link', { name: 'Members' })).toBeVisible();
    await expect(nav(invitee).getByRole('link', { name: 'Roles & permissions' })).toHaveCount(0);

    await nav(invitee).getByRole('link', { name: 'Members' }).click();
    await expect(invitee.getByRole('row', { name: new RegExp(ownerName) })).toBeVisible();
    await expect(invitee.getByRole('button', { name: /^(Suspend|Remove|Manage access)/ })).toHaveCount(0);
    await nav(invitee).getByRole('link', { name: 'Invitations' }).click();
    await expect(invitee.getByRole('heading', { name: 'Invitations' })).toBeVisible();
    await expect(invitee.getByRole('button', { name: 'Invite member' })).toHaveCount(0);
  });

  const orgId = await test.step('the API refuses what the member role does not grant', async () => {
    const orgs = await invitee.request.get('/api/v1/me/organizations');
    const { data } = (await orgs.json()) as { data: { id: string; slug: string }[] };
    const id = data.find((o) => o.slug === slug)!.id;
    const invite = await invitee.request.post(`/api/v1/orgs/${id}/invitations`, {
      data: { email: `nobody-${suffix}@example.test`, roleIds: [randomUUID()] },
    });
    expect(invite.status()).toBe(403);
    expect(((await invite.json()) as { error: { code: string } }).error.code).toBe('PERMISSION_DENIED');
    return id;
  });

  await test.step('owner assigns the custom role to the new member', async () => {
    await nav(owner).getByRole('link', { name: 'Members' }).click();
    await owner.getByRole('button', { name: `Manage access of ${inviteeName}` }).click();
    const drawer = owner.getByRole('dialog');
    await expect(drawer.getByText(`Access · ${inviteeName}`)).toBeVisible();
    await choose(owner, drawer, 'Role', roleName);
    await drawer.getByRole('button', { name: 'Assign role' }).click();
    await expect(owner.getByText('Role assigned.')).toBeVisible();
    await drawer.getByRole('tab', { name: 'Effective permissions' }).click();
    await expect(drawer.getByTestId('effective-permissions')).toContainText('members.create');
    await expect(drawer.getByTestId('effective-permissions')).toContainText('roles.read');
    await owner.keyboard.press('Escape');
  });

  await test.step('invitee sees the newly granted UI — and only that', async () => {
    await invitee.reload();
    await expect(nav(invitee).getByRole('link', { name: 'Roles & permissions' })).toBeVisible();
    await expect(invitee.getByRole('button', { name: 'Invite member' })).toBeVisible(); // members.create
    await nav(invitee).getByRole('link', { name: 'Roles & permissions' }).click();
    await expect(invitee.getByRole('button', { name: `View role ${roleName}` })).toBeVisible(); // read-only
    await expect(invitee.getByRole('button', { name: 'Create role' })).toHaveCount(0); // no roles.manage
    await nav(invitee).getByRole('link', { name: 'Members' }).click();
    await expect(invitee.getByRole('button', { name: `Manage access of ${ownerName}` })).toBeVisible(); // roles.read
    await expect(invitee.getByRole('button', { name: `Remove ${ownerName}` })).toHaveCount(0); // no members.delete
  });

  await test.step('a forbidden action is still blocked by the API', async () => {
    const createRole = await invitee.request.post(`/api/v1/orgs/${orgId}/roles`, {
      data: { key: `hack-${suffix}`, name: 'Hack', permissionKeys: [] },
    });
    expect(createRole.status()).toBe(403);
    expect(((await createRole.json()) as { error: { code: string } }).error.code).toBe('PERMISSION_DENIED');
  });

  await test.step('management pages fit a phone-width viewport (no horizontal page scroll)', async () => {
    await owner.setViewportSize({ width: 390, height: 844 });
    for (const path of ['members', 'invitations', 'roles']) {
      await owner.goto(`/o/${slug}/${path}`);
      await expect(owner.getByRole('table')).toBeVisible();
      // the sider collapses below the lg breakpoint after hydration (animated) — wait for the layout to settle
      await expect
        .poll(() => owner.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), {
          message: `/${path} overflows horizontally`,
        })
        .toBeLessThanOrEqual(0);
    }
    await owner.setViewportSize({ width: 1280, height: 800 });
  });

  await test.step('owner removes the member', async () => {
    await owner.goto(`/o/${slug}/members`);
    await owner.getByRole('button', { name: `Remove ${inviteeName}` }).click();
    await owner.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(owner.getByText(`${inviteeName} was removed from the organization.`)).toBeVisible();
    await expect(owner.getByRole('row', { name: new RegExp(inviteeName) })).toHaveCount(0);
  });

  await test.step('invitee loses access on the next request', async () => {
    await invitee.reload();
    await expect(invitee.getByText('Organization not found')).toBeVisible();
    const context = await invitee.request.get(`/api/v1/orgs/${orgId}/context`);
    expect(context.status()).toBe(403);
    expect(((await context.json()) as { error: { code: string } }).error.code).toBe('NOT_A_MEMBER');
  });

  await ownerContext.close();
  await inviteeContext.close();
});
