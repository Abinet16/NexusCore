/**
 * P9-4 flow 3: module marketplace and installation.
 *
 * Modules are first-party plugins bundled into core-api (`apps/core-api/src/modules.generated.ts`) and registered at boot
 * by the registry sync; since P10-1 the stack has one installable module (Project Management), so:
 *  - "catalog" test: marketplace, installed-modules page and navigation work for an owner and the API refuses to
 *    install a module that is not in the registry.
 *  - "install" test: runs install → active → installed list → Open link against the first installable module of the
 *    catalog; for Project Management it also creates a project through the module's own UI. It is skipped (reason in
 *    the report) only if the catalog has nothing installable.
 */
import { expect, type Page, test } from '@playwright/test';

import { createOrganization, newUser, organizationId, registerAndVerify, uniqueSuffix } from './support/flows';

interface CatalogEntry {
  key: string;
  name: string;
  installable: boolean;
  installation: { status: string } | null;
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });

async function ownerWithOrganization(page: Page, request: Parameters<typeof registerAndVerify>[1], prefix: string) {
  const suffix = uniqueSuffix();
  const slug = `mod-org-${suffix}`;
  await registerAndVerify(page, request, newUser(prefix, suffix));
  await createOrganization(page, `Mod Org ${suffix}`, slug);
  return { slug, orgId: await organizationId(page, slug) };
}

async function catalogOf(page: Page, orgId: string): Promise<CatalogEntry[]> {
  const res = await page.request.get(`/api/v1/orgs/${orgId}/modules/catalog`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { data: CatalogEntry[] }).data;
}

test('modules: owner browses the marketplace and installed modules; unknown module cannot be installed', async ({
  page,
  request,
}) => {
  const { slug, orgId } = await ownerWithOrganization(page, request, 'Modowner');

  await test.step('navigation offers Marketplace and Installed modules', async () => {
    await expect(nav(page).getByRole('link', { name: 'Marketplace' })).toBeVisible();
    await expect(nav(page).getByRole('link', { name: 'Installed modules' })).toBeVisible();
  });

  const catalog = await catalogOf(page, orgId);

  await test.step('the marketplace lists the registry (or says it is empty)', async () => {
    await nav(page).getByRole('link', { name: 'Marketplace' }).click();
    await expect(page).toHaveURL(new RegExp(`/o/${slug}/modules$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Module marketplace' })).toBeVisible();
    const table = page.getByRole('table', { name: 'Available modules' });
    await expect(table).toBeVisible();
    if (catalog.length === 0) await expect(table.getByText('No modules are available yet.')).toBeVisible();
    else await expect(table.getByRole('button', { name: /^Details of / }).first()).toBeVisible();
  });

  await test.step('installed modules page loads for the owner', async () => {
    await page.getByRole('link', { name: 'Installed modules' }).last().click();
    await expect(page).toHaveURL(new RegExp(`/o/${slug}/modules/installed$`));
    await expect(page.getByRole('table', { name: 'Installed modules' })).toBeVisible();
  });

  await test.step('installing a module that is not in the registry is refused by the API', async () => {
    const res = await page.request.post(`/api/v1/orgs/${orgId}/modules/no-such-module-${uniqueSuffix()}/install`, {
      data: {},
    });
    expect(res.status()).toBe(404);
  });
});

test('modules: owner installs and activates a module → listed as active', async ({ page, request }) => {
  const { slug, orgId } = await ownerWithOrganization(page, request, 'Installer');
  const candidate = (await catalogOf(page, orgId)).find((m) => m.installable && !m.installation);
  test.skip(!candidate, 'No installable module exists in the registry of this stack: nothing to install.');
  const mod = candidate!;

  await test.step('install from the marketplace', async () => {
    await page.goto(`/o/${slug}/modules`);
    await page.getByRole('button', { name: `Install ${mod.name}`, exact: true }).click();
    await expect(page.getByText(`Installing “${mod.name}”…`)).toBeVisible();
  });

  await test.step('it becomes active in Installed modules (enabling it if it lands disabled)', async () => {
    await nav(page).getByRole('link', { name: 'Installed modules' }).click();
    const row = page.getByRole('row', { name: new RegExp(mod.name) });
    await expect(row).toBeVisible();
    const enable = row.getByRole('button', { name: `Enable ${mod.name}` });
    await expect(enable.or(row.getByText('Active'))).toBeVisible({ timeout: 30_000 });
    if (await enable.isVisible()) await enable.click();
    await expect(row.getByText('Active')).toBeVisible({ timeout: 30_000 });
  });

  await test.step('the active module offers an Open link (module nav entries come from its manifest)', async () => {
    await page.reload();
    await expect(
      page.getByRole('row', { name: new RegExp(mod.name) }).getByRole('link', { name: `Open ${mod.name}` }),
    ).toBeVisible();
  });

  if (mod.key === 'project-management') {
    await test.step('Project Management: the module page loads and a project can be created', async () => {
      await page.goto(`/o/${slug}/m/project-management/projects`);
      await expect(page.getByRole('heading', { level: 1, name: 'Project Management' })).toBeVisible();
      await page.getByRole('button', { name: 'New project' }).click();
      await page.getByLabel('Name').fill('E2E project');
      await page.getByRole('button', { name: 'Create project' }).click();
      await expect(page.getByRole('link', { name: 'E2E project' })).toBeVisible();
    });
  }
});
