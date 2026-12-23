// The audit shared by security-release.ts and release-approval.ts (PROJ-1047).

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readAudit, withoutDocs } from './security-release-lib.ts';

export const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** Audits what a release of this ref would ship, without checking the ref out or installing it. */
export function audit(ref: string) {
  const dir = mkdtempSync(join(tmpdir(), 'audit-'));
  try {
    writeFileSync(join(dir, 'package.json'), git('show', `${ref}:package.json`));
    writeFileSync(join(dir, 'pnpm-lock.yaml'), withoutDocs(git('show', `${ref}:pnpm-lock.yaml`)));
    // pnpm exits 1 when it finds advisories, so only the output says whether it worked.
    const { stdout } = spawnSync('pnpm audit --prod --json', {
      cwd: dir,
      shell: true,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    return readAudit(stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
