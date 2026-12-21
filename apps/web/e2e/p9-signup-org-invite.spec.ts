/**
 * P9-4 flow 1: sign up → verify email (Mailpit) → create organization → invite a second user →
 * the second user (registered beforehand, signs in with the login form) accepts → sees the organization.
 * Creates its own users and organization; relies on nothing but a migrated database.
 */
import { expect, test } from '@playwright/test';

import { waitForEmailLink } from './support/mailpit';
import { createOrganization, newUser, registerAndVerify, signIn, uniqueSuffix } from './support/flows';

test('signup → verify → create org → invite → second user signs in and accepts → sees the org', async ({
  browser,
  request,
}) => {
  const suffix = uniqueSuffix();
  const owner = newUser('Owner', suffix);
  const invitee = newUser('Invitee', suffix);
  const orgName = `Flow Org ${suffix}`;
  const slug = `flow-org-${suffix}`;

  const ownerPage = await (await browser.newContext()).newPage();

  await test.step('owner signs up, verifies the email from Mailpit and creates an organization', async () => {
    await registerAndVerify(ownerPage, request, owner);
    await createOrganization(ownerPage, orgName, slug);
    await expect(ownerPage.getByTestId('current-organization')).toHaveText(orgName);
    await expect(ownerPage.getByRole('heading', { level: 1 })).toBeVisible();
  });

  await test.step('the second user has an account of their own (no organization yet)', async () => {
    const page = await (await browser.newContext()).newPage();
    await registerAndVerify(page, request, invitee);
    await page.goto('/select-organization');
    await expect(page.getByLabel('Organization name')).toBeVisible();
    await page.context().close();
  });

  await test.step('owner invites the second user', async () => {
    await ownerPage.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Invitations' }).click();
    await ownerPage.getByRole('button', { name: 'Invite member' }).click();
    const dialog = ownerPage.getByRole('dialog');
    await dialog.getByLabel('Email').fill(invitee.email);
    await dialog.getByRole('button', { name: 'Send invitation' }).click();
    await expect(ownerPage.getByText(`Invitation sent to ${invitee.email}.`)).toBeVisible();
    await expect(ownerPage.getByRole('row', { name: new RegExp(invitee.email) })).toContainText('pending');
  });

  const inviteLink = await waitForEmailLink(request, invitee.email, /invited you to join/i);
  expect(inviteLink.pathname).toMatch(/^\/invitations\/[A-Za-z0-9_-]{20,}$/);

  const inviteePage = await (await browser.newContext()).newPage();

  await test.step('the second user signs in and accepts the invitation', async () => {
    await signIn(inviteePage, invitee.email);
    await inviteePage.goto(inviteLink.toString());
    await expect(inviteePage.getByRole('heading', { name: `Join ${orgName}` })).toBeVisible();
    await expect(inviteePage.getByText(`Signed in as ${invitee.name}`)).toBeVisible();
    await inviteePage.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(inviteePage).toHaveURL(new RegExp(`/o/${slug}$`));
  });

  await test.step('the second user sees the organization and is listed as a member', async () => {
    await expect(inviteePage.getByTestId('current-organization')).toHaveText(orgName);
    await inviteePage.goto('/select-organization');
    await expect(inviteePage.getByText(orgName)).toBeVisible();
    await inviteePage.goto(`/o/${slug}/members`);
    await expect(inviteePage.getByRole('row', { name: new RegExp(invitee.name) })).toBeVisible();
    await expect(inviteePage.getByRole('row', { name: new RegExp(owner.name) })).toBeVisible();
  });

  await test.step('the owner sees the new member', async () => {
    await ownerPage.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Members' }).click();
    await expect(ownerPage.getByRole('row', { name: new RegExp(invitee.name) })).toBeVisible();
  });
});
