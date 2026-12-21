import { defineServerModule } from '@nexuscore/plugin-sdk/server';

import manifest from '../manifest.js';
import { ProjectManagementModule } from './project-management.module.js';

export { ProjectManagementModule };
export default defineServerModule({ manifest, nestModule: ProjectManagementModule });
