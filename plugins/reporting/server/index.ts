import { defineServerModule } from '@nexuscore/plugin-sdk/server';

import manifest from '../manifest.js';
import { ReportingModule } from './reporting.module.js';

export { ReportingModule };
export default defineServerModule({ manifest, nestModule: ReportingModule });
