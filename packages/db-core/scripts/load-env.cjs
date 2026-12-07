// Loads ./.env (if present) without overriding variables already set in the environment (CI).
const { existsSync } = require('node:fs');

if (existsSync('.env')) process.loadEnvFile('.env');
