/** Global `billing.features` access for FeatureCatalogSync (no tenant scope; never deletes). */
import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../database/prisma.service.js';
import type { DesiredFeature, ExistingFeature } from '../domain/feature-catalog-plan.js';

@Injectable()
export class FeatureCatalogSyncRepository {
  constructor(private readonly prisma: PrismaService) {}

  all(): Promise<ExistingFeature[]> {
    return this.prisma.feature.findMany();
  }

  create(f: DesiredFeature): Promise<unknown> {
    return this.prisma.feature.upsert({ where: { key: f.key }, create: f, update: {} });
  }

  update(f: DesiredFeature): Promise<unknown> {
    const { key, description, ...rest } = f;
    return this.prisma.feature.update({
      where: { key },
      data: { ...rest, ...(description === null ? {} : { description }) },
    });
  }
}
