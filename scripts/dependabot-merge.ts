// Merges Dependabot security PRs that are safe and files a ticket for stuck ones (PROJ-1047).
// Run by .github/workflows/dependabot-merge.yml. A read-only local run:
//
//   GH_TOKEN=$(gh auth token) GITHUB_REPOSITORY=<owner>/<repo> node scripts/dependabot-merge.ts
//
// Nothing is changed unless DRY_RUN is exactly "false".

import { appendFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { type Decision, decide, type PullRequest } from './dependabot-merge-lib.ts';

const MARKER = 'stuck-ticketed';

const env = process.env;
const dryRun = env.DRY_RUN !== 'false';
const repo = env.GITHUB_REPOSITORY;

async function github<T>(path: string, init?: { method: string; body: unknown }): Promise<T> {
  const token = init ? env.MERGE_TOKEN : env.GH_TOKEN;
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    method: init?.method ?? 'GET',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: init && JSON.stringify(init.body),
  });
  if (!res.ok) {
    const { message } = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(`GitHub ${init?.method ?? 'GET'} ${path}: ${res.status} ${message ?? ''}`);
  }
  return (await res.json()) as T;
}

async function paginate<T>(path: string, pick = (page: unknown) => page as T[]): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const items = pick(await github(`${path}${sep}per_page=100&page=${page}`));
    all.push(...items);
    if (items.length < 100) return all;
  }
}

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
  const checks = await paginate<{
    name: string;
    status: string;
    conclusion: string | null;
    app: { slug: string };
  }>(`/commits/${api.head.sha}/check-runs`, (page) => (page as { check_runs: never[] }).check_runs);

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
      checks: checks.map((c) => ({ ...c, app: c.app.slug })),
    },
  };
}

async function fileTicket(api: ApiPull, decision: Decision): Promise<string> {
  const { PROJEKTOR_URL: url, PROJEKTOR_WORKSPACE: workspace, PROJEKTOR_TOKEN: token } = env;
  if (!url || !workspace || !token) {
    throw new Error(
      'no ticket filed: PROJEKTOR_URL, PROJEKTOR_WORKSPACE and PROJEKTOR_TOKEN must all be set',
    );
  }
  const packages = decision.packages.join(', ') || 'unknown';
  const res = await fetch(`${url.replace(/\/+$/, '')}/api/issues`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Workspace-Slug': workspace,
    },
    body: JSON.stringify({
      projectId: 'PROJ',
      type: 'bug',
      priority: 'high',
      title: `Dependabot security PR #${api.number} is stuck (${packages})`.slice(0, 500),
      body: [
        `Pull request: ${api.html_url}`,
        `Packages: ${packages}`,
        '',
        'Why it was not merged:',
        ...decision.reasons.map((r) => `- ${r}`),
      ].join('\n'),
    }),
  });
  // The response body is not logged: the run log is public.
  if (!res.ok) throw new Error(`no ticket filed: projektor answered ${res.status}`);
  return `PROJ-${((await res.json()) as { number: number }).number}`;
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
    ref = await fileTicket(api, decision);
  } catch (err) {
    throw new Error(`stuck (${why}); ${(err as Error).message}`);
  }
  await github(`/issues/${number}/labels`, { method: 'POST', body: { labels: [MARKER] } });
  return `stuck, filed ${ref}: ${why}`;
}

function report(line: string) {
  console.log(line);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
}

// Read from the ruleset so this cannot drift from it. GitHub still enforces it on merge.
const rules = await github<
  { type: string; parameters?: { required_status_checks?: { context: string }[] } }[]
>('/rules/branches/main');
const requiredChecks = rules
  .filter((r) => r.type === 'required_status_checks')
  .flatMap((r) => r.parameters?.required_status_checks ?? [])
  .map((c) => c.context);
if (requiredChecks.length === 0) throw new Error('main has no required checks; not merging anything');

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
