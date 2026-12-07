/** Unit tests (no infrastructure). */
module.exports = {
  ...require('@nexuscore/config/jest'),
  roots: ['<rootDir>/src'],
  testPathIgnorePatterns: ['/node_modules/', '\\.int\\.test\\.ts$'],
};
