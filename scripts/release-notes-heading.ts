// Run by release-prepare.yml: node scripts/release-notes-heading.ts <version>

import { readFileSync, writeFileSync } from 'node:fs';
import { renameUnreleased } from './security-release-lib.ts';

const version = process.argv[2];
if (!version) throw new Error('usage: release-notes-heading.ts <version>');

const file = 'apps/docs/src/content/docs/agents/mcp-changes.md';
writeFileSync(file, renameUnreleased(readFileSync(file, 'utf8'), version));
