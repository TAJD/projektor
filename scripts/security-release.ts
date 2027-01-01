// Releases a patch when a high or critical security fix is on main (PROJ-1047).
// Run by .github/workflows/dependabot-merge.yml. A read-only local run:
//
//   GH_TOKEN=$(gh auth token) GITHUB_REPOSITORY=<owner>/<repo> node scripts/security-release.ts due
//
// `due` changes nothing and, unless DRY_RUN is exactly "false", asks for no release PR.
// BASE_REF and HEAD_REF compare two other refs, in a dry run only.
// `merge` waits for the checks of a PR this workflow opened, then merges it or files a ticket.

import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  checkRuns,
  fileTicket,
  github,
  MARKER,
  paginate,
  report,
  requiredChecks,
} from './automation-api.ts';
import {
  latestRelease,
  readAudit,
  releaseDue,
  releasePrState,
  withoutDocs,
} from './security-release-lib.ts';

// CI takes 8 to 17 minutes. The app token expires after an hour.
const WAIT_MS = 45 * 60 * 1000;

const env = process.env;
const dryRun = env.DRY_RUN !== 'false';

const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** Audits what a release of this ref would ship, without checking the ref out or installing it. */
function audit(ref: string) {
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

async function due() {
  if ((env.BASE_REF || env.HEAD_REF) && !dryRun) {
    throw new Error('BASE_REF and HEAD_REF are for dry runs only');
  }
  const lastTag = env.BASE_REF || latestRelease(git('tag', '--list').split(/\r?\n/));
  if (!lastTag) throw new Error('no release tag found');
  const head = env.HEAD_REF || 'HEAD';
  const pulls = await paginate<{ number: number; labels: { name: string }[] }>(
    '/pulls?state=open&base=main',
  );
  const decision = releaseDue({
    lastTag,
    mainVersion: JSON.parse(git('show', `${head}:apps/web/package.json`)).version,
    openReleasePrs: pulls
      .filter((p) => p.labels.some((l) => l.name === 'release'))
      .map((p) => ({ number: p.number, ticketed: p.labels.some((l) => l.name === MARKER) })),
    released: audit(lastTag),
    main: audit(head),
  });

  report(`## Security release${dryRun ? ' (dry run)' : ''}`);
  if (decision.blocked) {
    process.exitCode = 1;
    return report(`Blocked: ${decision.reason}`);
  }
  if (!decision.due) return report(`Not due: ${decision.reason}`);
  report(`Due: ${decision.reason}`);
  if (dryRun) return report('Would open a patch release PR and merge it when its checks pass.');
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, 'open=true\n');
}

async function waitAndMerge(number: string, sha: string): Promise<string[]> {
  const deadline = Date.now() + WAIT_MS;
  let required: string[] | undefined;
  for (;;) {
    let state: ReturnType<typeof releasePrState>;
    try {
      required ??= await requiredChecks();
      const { head } = await github<{ head: { sha: string } }>(`/pulls/${number}`);
      state = releasePrState({ headSha: head.sha, checks: await checkRuns(sha) }, sha, required);
    } catch (err) {
      // One failed read says nothing about the PR. The deadline still ends the wait.
      state = { action: 'wait', reasons: [(err as Error).message] };
    }
    if (state.action === 'stuck') return state.reasons;
    if (state.action === 'merge') {
      await github(`/pulls/${number}/merge`, {
        method: 'PUT',
        body: { sha, merge_method: 'squash' },
      });
      report(`Merged PR #${number} at ${sha}.`);
      return [];
    }
    if (Date.now() > deadline) {
      return [`not finished after ${WAIT_MS / 60_000} minutes`, ...state.reasons];
    }
    await sleep(30_000);
  }
}

async function merge() {
  const { PR_KIND: kind, PR_NUMBER: number, PR_SHA: sha } = env;
  if (!kind || !number || !sha) throw new Error('PR_KIND, PR_NUMBER and PR_SHA must be set');
  if (dryRun) throw new Error('merge does not run as a dry run');

  // An error must reach the ticket too: the open PR stops later runs from trying again.
  const reasons = await waitAndMerge(number, sha).catch((err: Error) => [err.message]);
  if (reasons.length === 0) return;

  process.exitCode = 1;
  const why = reasons.join('; ');
  const pr = await github<{ html_url: string; labels: { name: string }[] }>(`/pulls/${number}`);
  if (pr.labels.some((l) => l.name === MARKER)) {
    return report(`${kind} PR #${number} is stuck, already ticketed: ${why}`);
  }
  const ref = await fileTicket(`${kind} PR #${number} is stuck`, [
    `Pull request: ${pr.html_url}`,
    '',
    'Why it was not merged:',
    ...reasons.map((r) => `- ${r}`),
  ]);
  await github(`/issues/${number}/labels`, { method: 'POST', body: { labels: [MARKER] } });
  report(`${kind} PR #${number} is stuck, filed ${ref}: ${why}`);
}

const command = { due, merge }[process.argv[2] as 'due' | 'merge'];
if (!command) throw new Error('usage: security-release.ts due|merge');
await command();
