/**
 * P9-4 flow 2: organization owner opens billing and moves to a paid plan.
 *
 * Real provider sandboxes are not available. Billing-service registers its built-in FakePaymentProvider outside
 * production (NODE_ENV development/test), so the real checkout is created for real (invoice + payment + provider
 * session); only the hosted payment page is out of reach: its host `fake-pay.test` does not exist, so the browser
 * request is fulfilled by a stub in the test (network stub, no product code involved). The provider's "payment
 * succeeded" webhook is then delivered to billing-service signed exactly like a provider would (HMAC with the
 * fake provider's dev secret), which settles the invoice and activates the plan.
 */
import { createHmac, randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { createOrganization, newUser, organizationId, registerAndVerify, uniqueSuffix } from './support/flows';

const BILLING_URL = process.env.E2E_BILLING_URL ?? 'http://127.0.0.1:4300';
// Same secret playwright.config.ts hands to billing-service + worker (the fake provider has no default secret outside tests)
const FAKE_WEBHOOK_SECRET = process.env.E2E_FAKE_PROVIDER_WEBHOOK_SECRET ?? 'e2e-fake-webhook-secret';
const FAKE_CHECKOUT_HOST = 'fake-pay.test';

test('billing: choose a paid plan → checkout starts with a pending invoice → webhook settles it → plan active', async ({
  page,
  request,
}) => {
  const suffix = uniqueSuffix();
  const owner = newUser('Payer', suffix);
  const slug = `pay-org-${suffix}`;
  const billingPath = `/o/${slug}/billing`;

  await page.route(`https://${FAKE_CHECKOUT_HOST}/**`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Fake checkout</title><h1>Fake checkout</h1>',
    }),
  );

  await test.step('owner signs up, creates an organization and opens billing (Free plan)', async () => {
    await registerAndVerify(page, request, owner);
    await createOrganization(page, `Pay Org ${suffix}`, slug);
    await page.goto(billingPath);
    await expect(page.getByRole('heading', { level: 1, name: 'Billing' })).toBeVisible();
    // the Free subscription is provisioned asynchronously by the worker (organization.created event)
    await expect(async () => {
      await page.reload();
      await expect(page.getByTestId('subscription-status')).toHaveText('active', { timeout: 3_000 });
    }).toPass({ timeout: 40_000 });
    await expect(page.getByTestId('plan-free')).toContainText('Current plan');
  });

  let providerReference = '';
  await test.step('choosing the Business plan sends the owner to the provider checkout page', async () => {
    const plan = page.getByTestId('plan-business');
    await plan.getByRole('button', { name: 'Change plan' }).first().click();
    await page.locator('.ant-popconfirm').getByRole('button', { name: 'Change plan' }).click();
    await page.waitForURL(`https://${FAKE_CHECKOUT_HOST}/checkout/**`);
    await expect(page.getByRole('heading', { name: 'Fake checkout' })).toBeVisible();
    providerReference = new URL(page.url()).pathname.split('/').pop()!;
    expect(providerReference).toMatch(/^fake_/);
  });

  const orgId = await organizationId(page, slug);

  const invoiceId = await test.step('a pending invoice exists for the plan change', async () => {
    const res = await page.request.get(`/api/v1/orgs/${orgId}/billing/invoices`);
    expect(res.status()).toBe(200);
    const { data } = (await res.json()) as { data: { id: string; status: string }[] };
    const open = data.filter((i) => i.status === 'open');
    expect(open).toHaveLength(1);
    return open[0]!.id;
  });

  await test.step('returning before the provider confirms shows a processing state, not success', async () => {
    await page.goto(`${billingPath}/return?status=success&invoiceId=${invoiceId}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Payment' })).toBeVisible();
    await expect(page.getByTestId('return-processing')).toBeVisible();
    await expect(page.getByText('Payment received')).toHaveCount(0);
  });

  await test.step('the provider webhook (signed) settles the invoice; the return page confirms it', async () => {
    const body = JSON.stringify({ id: `e2e-${randomUUID()}`, type: 'payment.succeeded', providerReference });
    const signature = createHmac('sha256', FAKE_WEBHOOK_SECRET).update(body).digest('hex');
    const hook = await request.post(`${BILLING_URL}/api/v1/webhooks/stripe`, {
      headers: { 'content-type': 'application/json', 'x-fake-signature': signature },
      data: body,
    });
    expect(hook.status()).toBe(200);
    await expect(page.getByText('Payment received')).toBeVisible({ timeout: 30_000 });
  });

  await test.step('billing shows the Business plan as current and the invoice as paid', async () => {
    await page.goto(billingPath);
    await expect(page.getByTestId('plan-business')).toContainText('Current plan');
    await expect(page.getByTestId('subscription-status')).toHaveText('active');
    await page.getByRole('tab', { name: 'Invoices' }).click();
    await expect(
      page
        .getByRole('table', { name: /invoices/i })
        .getByText('paid')
        .first(),
    ).toBeVisible();
  });

  await test.step('a forged webhook (bad signature) is rejected', async () => {
    const body = JSON.stringify({ id: `e2e-${randomUUID()}`, type: 'payment.succeeded', providerReference });
    const hook = await request.post(`${BILLING_URL}/api/v1/webhooks/stripe`, {
      headers: { 'content-type': 'application/json', 'x-fake-signature': '00'.repeat(32) },
      data: body,
    });
    expect(hook.status()).toBeGreaterThanOrEqual(400);
    expect(hook.status()).toBeLessThan(500);
  });
});
