#!/usr/bin/env node
// The generated Prisma client (custom output, ADR-0013) is plain JS + engine binary that resolves its
// files via __dirname, so it is copied next to the compiled entry point instead of being re-compiled.
import { cpSync, existsSync } from 'node:fs';

if (!existsSync('src/generated/client')) {
  console.error('src/generated/client missing — run `pnpm db:generate` first');
  process.exit(1);
}
cpSync('src/generated', 'dist/generated', { recursive: true });
