import { runHealthChecks } from '../health/health.module.js';

describe('runHealthChecks', () => {
  it('ok when all checks pass', async () => {
    const r = await runHealthChecks([{ name: 'db', check: async () => undefined }]);
    expect(r.status).toBe('ok');
    expect(r.checks.db?.status).toBe('up');
  });

  it('down when a critical check fails or times out; degraded for non-critical', async () => {
    const r = await runHealthChecks(
      [
        { name: 'db', check: async () => Promise.reject(new Error('connection refused\nstack...')) },
        { name: 'redis', check: () => new Promise(() => undefined) },
        { name: 'core-api', critical: false, check: async () => Promise.reject(new Error('x')) },
      ],
      20,
    );
    expect(r.status).toBe('down');
    expect(r.checks.db).toMatchObject({ status: 'down', error: 'connection refused' });
    expect(r.checks.redis?.error).toMatch(/timeout/);
    const d = await runHealthChecks([
      { name: 'peer', critical: false, check: async () => Promise.reject(new Error('x')) },
    ]);
    expect(d.status).toBe('degraded');
  });
});
