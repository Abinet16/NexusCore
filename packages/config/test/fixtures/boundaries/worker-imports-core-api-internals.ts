// FIXTURE — worker may only import core-api's `/domain` entry point. Must FAIL lint.
import { AppModule } from '@nexuscore/core-api/dist/app.module';

export const app = AppModule;
