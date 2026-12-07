/** Unit tests for framework-free modules (api-client, edge routes, health fetcher). */
module.exports = {
  ...require('@nexuscore/config/jest'),
  roots: ['<rootDir>/src'],
  moduleNameMapper: {
    ...require('@nexuscore/config/jest').moduleNameMapper,
    '^@/(.*)$': '<rootDir>/src/$1',
  },
};
