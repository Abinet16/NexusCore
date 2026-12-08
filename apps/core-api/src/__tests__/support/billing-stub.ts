/**
 * Stub of billing-service's internal entitlements API for core-api integration tests. Verifies core's
 * Ed25519 service token (audience billing-service, scope entitlements:read, replay) like the real service.
 * Default answer: every catalog feature enabled and unlimited (so pre-Phase-5 tests are unaffected);
 * tests program per-org snapshots, take the stub "down" and count calls.
 */
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  CORE_FEATURES,
  type EntitlementSnapshot,
  type EntitlementSnapshotResponse,
  type FeatureEntitlement,
} from '@nexuscore/contracts';
import { MemoryReplayStore, parseTrustedKeys, ServiceTokenVerifier } from '@nexuscore/service-kit';

export function unlimitedSnapshot(organizationId: string, version = 0): EntitlementSnapshot {
  const features: Record<string, FeatureEntitlement> = {};
  for (const key of Object.values(CORE_FEATURES)) {
    const type = key.startsWith('limit.') ? 'limit' : key.startsWith('meter.') ? 'metered' : 'boolean';
    features[key] = { type, enabled: true, limit: null };
  }
  return {
    organizationId,
    version,
    computedAt: new Date().toISOString(),
    planKey: 'test-unlimited',
    source: 'subscription',
    readOnly: false,
    features,
    meterPeriods: {},
  };
}

export class BillingStub {
  private server!: Server;
  url = '';
  down = false;
  readonly calls: string[] = [];
  private readonly answers = new Map<string, EntitlementSnapshot>();

  constructor(private readonly verifier: ServiceTokenVerifier) {}

  static async start(corePublicPem: string, coreKid: string): Promise<BillingStub> {
    const verifier = new ServiceTokenVerifier({
      audience: 'billing-service',
      trustedKeys: parseTrustedKeys({ 'core-api': { [coreKid]: corePublicPem } }),
      replayStore: new MemoryReplayStore(),
    });
    const stub = new BillingStub(verifier);
    stub.server = createServer((req, res) => void stub.handle(req.url ?? '', req.headers.authorization, res));
    await new Promise<void>((r) => stub.server.listen(0, '127.0.0.1', r));
    stub.url = `http://127.0.0.1:${(stub.server.address() as AddressInfo).port}`;
    return stub;
  }

  /** Programs the snapshot billing returns for an org (version taken from the snapshot). */
  set(snapshot: EntitlementSnapshot): void {
    this.answers.set(snapshot.organizationId, snapshot);
  }

  private async handle(url: string, auth: string | undefined, res: ServerResponse) {
    if (this.down) {
      res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":{"code":"INTERNAL_ERROR"}}');
      return;
    }
    try {
      const [scheme, token] = (auth ?? '').split(' ');
      if (scheme !== 'Service' || !token) throw new Error('no token');
      const { claims } = await this.verifier.verify(token);
      const match = /^\/internal\/v1\/entitlements\/([0-9a-f-]{36})$/.exec(url);
      if (!match || !claims.scope.includes('entitlements:read')) throw new Error('bad scope/path');
      const orgId = match[1]!;
      this.calls.push(orgId);
      const snapshot = this.answers.get(orgId) ?? unlimitedSnapshot(orgId);
      const body: EntitlementSnapshotResponse = { snapshot, subscription: null, accountProvisioned: true };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: body }));
    } catch (error) {
      res
        .writeHead(401, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error: { code: 'SERVICE_UNAUTHORIZED', message: String(error) } }));
    }
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((r) => this.server.close(r));
  }
}
