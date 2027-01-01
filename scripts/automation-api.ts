// GitHub and projektor calls shared by the dependency automation scripts (PROJ-1047).
// Reads GH_TOKEN, MERGE_TOKEN (writes), GITHUB_REPOSITORY and PROJEKTOR_*.

import { appendFileSync } from 'node:fs';
import type { Check } from './dependabot-merge-lib.ts';

export const MARKER = 'stuck-ticketed';

const env = process.env;

export async function github<T>(path: string, init?: { method: string; body: unknown }): Promise<T> {
  const token = init ? env.MERGE_TOKEN : env.GH_TOKEN;
  const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}${path}`, {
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

export async function paginate<T>(path: string, pick = (page: unknown) => page as T[]): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const items = pick(await github(`${path}${sep}per_page=100&page=${page}`));
    all.push(...items);
    if (items.length < 100) return all;
  }
}

// Read from the ruleset so this cannot drift from it. GitHub still enforces it on merge.
export async function requiredChecks(): Promise<string[]> {
  const rules = await github<
    { type: string; parameters?: { required_status_checks?: { context: string }[] } }[]
  >('/rules/branches/main');
  const names = rules
    .filter((r) => r.type === 'required_status_checks')
    .flatMap((r) => r.parameters?.required_status_checks ?? [])
    .map((c) => c.context);
  if (names.length === 0) throw new Error('main has no required checks; not merging anything');
  return names;
}

export async function checkRuns(sha: string): Promise<Check[]> {
  const checks = await paginate<{
    name: string;
    status: string;
    conclusion: string | null;
    app: { slug: string };
  }>(`/commits/${sha}/check-runs`, (page) => (page as { check_runs: never[] }).check_runs);
  return checks.map((c) => ({ ...c, app: c.app.slug }));
}

async function projektor<T>(path: string, body?: unknown): Promise<T> {
  const { PROJEKTOR_URL: url, PROJEKTOR_WORKSPACE: workspace, PROJEKTOR_TOKEN: token } = env;
  if (!url || !workspace || !token) {
    throw new Error(
      'no ticket filed: PROJEKTOR_URL, PROJEKTOR_WORKSPACE and PROJEKTOR_TOKEN must all be set',
    );
  }
  const res = await fetch(`${url.replace(/\/+$/, '')}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Workspace-Slug': workspace,
    },
    body: body && JSON.stringify(body),
  });
  // The response body is not logged: the run log is public.
  if (!res.ok) throw new Error(`no ticket filed: projektor answered ${res.status}`);
  return (await res.json()) as T;
}

/** True if a ticket, open or closed, mentions this text. */
export async function ticketExists(text: string): Promise<boolean> {
  const query = new URLSearchParams({ projectId: 'PROJ', q: text, limit: '1' });
  const hits = await projektor<unknown[]>(`/api/issues/search?${query}`);
  return hits.length > 0;
}

export async function fileTicket(
  title: string,
  body: string[],
  priority: 'high' | 'medium' = 'high',
): Promise<string> {
  const { number } = await projektor<{ number: number }>('/api/issues', {
    projectId: 'PROJ',
    type: 'bug',
    priority,
    title: title.slice(0, 500),
    body: body.join('\n'),
  });
  return `PROJ-${number}`;
}

export function report(line: string) {
  console.log(line);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
}
