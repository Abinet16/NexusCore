/**
 * Structural view of the tenant-scoped, module-restricted Prisma client behind PLUGIN_DB (`raSavedReport` only — core
 * restricts every other model). Modules never import Prisma, so the delegate methods used are typed here.
 */
export interface SavedReportRow {
  id: string;
  organizationId: string;
  name: string;
  kind: string;
  rangeDays: number;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
}

type Where = Record<string, unknown>;

export interface RaSavedReportDelegate {
  findMany(args: { where?: Where; orderBy?: unknown; take?: number }): Promise<SavedReportRow[]>;
  findFirst(args: { where?: Where }): Promise<SavedReportRow | null>;
  count(args?: { where?: Where }): Promise<number>;
  create(args: { data: Record<string, unknown> }): Promise<SavedReportRow>;
  delete(args: { where: Where }): Promise<SavedReportRow>;
}

export interface RaClient {
  raSavedReport: RaSavedReportDelegate;
}
