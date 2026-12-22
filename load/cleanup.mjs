/** Restores the seeded platform admin (removes the TOTP enrollment done by load/seed.mjs). `pnpm load:cleanup` */
import { readFixture, restoreAdmin } from './lib/common.mjs';

const fixture = readFixture();
if (!fixture) console.log('no load/.data/fixture.json - nothing to restore');
else console.log((await restoreAdmin(fixture)) ? 'admin 2FA removed' : 'admin had no 2FA - nothing to do');
