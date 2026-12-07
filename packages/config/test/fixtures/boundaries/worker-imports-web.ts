// FIXTURE — worker must not import the web app. Must FAIL lint.
import { apiClient } from '@nexuscore/web/src/lib/api-client';

export const client = apiClient;
