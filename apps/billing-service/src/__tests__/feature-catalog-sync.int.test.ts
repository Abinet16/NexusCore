/** FeatureCatalogSync against the dev billing DB: idempotent, seed features untouched. */
import { generateKeyPairSync, randomBytes } from 'node:crypto';

import { type ModuleManifest } from '@nexuscore/contracts';

import { loadBillingServiceConfig } from '../config/billing-service.config.js';
import { PrismaService } from '../database/prisma.service.js';
import { FeatureCatalogSyncRepository } from '../modules/catalog/infrastructure/feature-catalog-sync.repository.js';
import { FeatureCatalogSyncService } from '../modules/catalog/application/feature-catalog-sync.service.js';

describe('FeatureCatalogSync (int)', () => {
  // throwaway key: the suite makes no signed calls, but the config requires one (CI has no .env.local)
  const env = {
    ...process.env,
    SERVICE_PRIVATE_KEY: generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
  const config = loadBillingServiceConfig(env);
  const prisma = new PrismaService(config);
  const id = `sync-${randomBytes(3).toString('hex')}`;
  const manifest = {
    manifestVersion: 1,
    id,
    name: 'Sync Test',
    version: '1.0.0',
    description: 'd',
    author: 't',
    category: 'other',
    platform: { minVersion: '0.1.0' },
    dependencies: [],
    permissions: [],
    navigation: [],
    requiredFeatures: [`module.${id}`],
    features: [{ key: `limit.${id}_items`, name: 'Items', type: 'limit', unit: 'items' }],
    uninstall: { dataRetentionDays: 1 },
  } as ModuleManifest;

  afterAll(async () => {
    await prisma.feature.deleteMany({ where: { moduleKey: id } });
    await prisma.$disconnect();
  });

  it('upserts twice idempotently and leaves other features untouched', async () => {
    const snapshot = async () => prisma.feature.findMany({ where: { moduleKey: null }, orderBy: { key: 'asc' } });
    const before = await snapshot();
    const svc = new FeatureCatalogSyncService(new FeatureCatalogSyncRepository(prisma), config, [manifest]);

    const first = await svc.sync();
    expect(first.create.map((f) => f.key)).toEqual([`module.${id}`, `limit.${id}_items`]);
    const rows = await prisma.feature.findMany({ where: { moduleKey: id }, orderBy: { key: 'asc' } });
    expect(rows).toHaveLength(2);

    const second = await svc.sync();
    expect(second.create).toEqual([]);
    expect(second.update).toEqual([]);
    expect(await prisma.feature.findMany({ where: { moduleKey: id }, orderBy: { key: 'asc' } })).toEqual(rows);
    expect(await snapshot()).toEqual(before);
  });

  it('is skipped when disabled', async () => {
    const off = loadBillingServiceConfig({ ...env, FEATURE_CATALOG_SYNC_ENABLED: 'false' });
    const svc = new FeatureCatalogSyncService(new FeatureCatalogSyncRepository(prisma), off, [manifest]);
    const spy = jest.spyOn(svc, 'sync');
    await svc.onApplicationBootstrap();
    expect(spy).not.toHaveBeenCalled();
  });
});
