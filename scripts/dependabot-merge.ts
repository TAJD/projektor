// Merges Dependabot security PRs that are safe and files a ticket for stuck ones (PROJ-1047).
// Run by .github/workflows/dependabot-merge.yml. A read-only local run:
//
//   GH_TOKEN=$(gh auth token) GITHUB_REPOSITORY=<owner>/<repo> node scripts/dependabot-merge.ts
//
// Nothing is changed unless DRY_RUN is exactly "false".

import { setTimeout as sleep } from 'node:timers/promises';
import {
  checkRuns,
  fileTicket,
  github,
  MARKER,
  paginate,
  report,
  requiredChecks as loadRequiredChecks,
} from './automation-api.ts';
import { type Decision, decide, type PullRequest } from './dependabot-merge-lib.ts';

const env = process.env;
const dryRun = env.DRY_RUN !== 'false';
const repo = env.GITHUB_REPOSITORY;

interface ApiPull {
  number: number;
  html_url: string;
  user: { login: string };
  head: { sha: string; repo: { full_name: string } | null };
  labels: { name: string }[];
  created_at: string;
  draft: boolean;
  mergeable: boolean | null;
  commits: number;
  changed_files: number;
}

async function load(number: number): Promise<{ api: ApiPull; pr: PullRequest }> {
  let api = await github<ApiPull>(`/pulls/${number}`);
  // GitHub works out `mergeable` in the background after the first request for it, and its
  // docs say to ask again.
  for (let asked = 1; api.mergeable === null && asked < 5; asked++) {
    await sleep(2000);
    api = await github<ApiPull>(`/pulls/${number}`);
  }
  const commits = await paginate<{
    sha: string;
    author: { login: string } | null;
    committer: { login: string } | null;
    commit: { message: string; verification: { verified: boolean } };
  }>(`/pulls/${number}/commits`);
  const files = await paginate<{ filename: string; previous_filename?: string }>(
    `/pulls/${number}/files`,
  );
  return {
    api,
    pr: {
      authorLogin: api.user.login,
      sameRepo: api.head.repo?.full_name === repo,
      createdAt: api.created_at,
      draft: api.draft,
      mergeable: api.mergeable,
      headSha: api.head.sha,
      commitCount: api.commits,
      commits: commits.map((c) => ({
        sha: c.sha,
        authorLogin: c.author?.login,
        committerLogin: c.committer?.login,
        verified: c.commit.verification.verified,
        message: c.commit.message,
      })),
      fileCount: api.changed_files,
      files: files.flatMap((f) => (f.previous_filename ? [f.filename, f.previous_filename] : [f.filename])),
      checks: await checkRuns(api.head.sha),
    },
  };
}

async function fileStuckTicket(api: ApiPull, decision: Decision): Promise<string> {
  const packages = decision.packages.join(', ') || 'unknown';
  return fileTicket(`Dependabot security PR #${api.number} is stuck (${packages})`, [
    `Pull request: ${api.html_url}`,
    `Packages: ${packages}`,
    '',
    'Why it was not merged:',
    ...decision.reasons.map((r) => `- ${r}`),
  ]);
}

async function handle(number: number, requiredChecks: string[]): Promise<string> {
  const { api, pr } = await load(number);
  const decision = decide(pr, requiredChecks, new Date());
  const why = decision.reasons.join('; ');

  if (decision.action === 'ignore') return `ignored: ${why}`;
  if (decision.action === 'wait') return `waiting: ${why}`;
  if (decision.action === 'merge') {
    if (dryRun) return `would merge ${pr.headSha}`;
    await github(`/pulls/${number}/merge`, {
      method: 'PUT',
      body: { sha: pr.headSha, merge_method: 'squash' },
    });
    return `merged ${pr.headSha}`;
  }

  if (api.labels.some((l) => l.name === MARKER)) return `stuck, already ticketed: ${why}`;
  if (dryRun) return `stuck, would file a ticket (${decision.packages.join(', ')}): ${why}`;
  let ref: string;
  try {
    ref = await fileStuckTicket(api, decision);
  } catch (err) {
    throw new Error(`stuck (${why}); ${(err as Error).message}`);
  }
  await github(`/issues/${number}/labels`, { method: 'POST', body: { labels: [MARKER] } });
  return `stuck, filed ${ref}: ${why}`;
}

const requiredChecks = await loadRequiredChecks();

const pulls = await paginate<ApiPull>('/pulls?state=open&base=main');
const dependabot = pulls.filter((p) => p.user.login === 'dependabot[bot]');
report(`## Dependabot security PRs${dryRun ? ' (dry run)' : ''}`);
report(`Required checks: ${requiredChecks.join(', ')}`);
if (dependabot.length === 0) report('No open Dependabot PRs.');

for (const { number } of dependabot) {
  try {
    report(`- #${number} ${await handle(number, requiredChecks)}`);
  } catch (err) {
    report(`- #${number} ERROR: ${(err as Error).message}`);
    process.exitCode = 1;
  }
}
