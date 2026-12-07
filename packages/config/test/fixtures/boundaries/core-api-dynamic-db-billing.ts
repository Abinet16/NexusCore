// FIXTURE — dynamic import of db-billing from core-api. Must FAIL lint.
export const load = () => import('@nexuscore/db-billing');
