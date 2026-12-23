// Pure decision logic for scripts/dependabot-merge.ts (PROJ-1047).

const DEPENDABOT = 'dependabot[bot]';
const STUCK_AFTER_MS = 3 * 24 * 60 * 60 * 1000;

export interface Check {
  name: string;
  app: string;
  status: string;
  conclusion: string | null;
}

export interface PullRequest {
  authorLogin: string;
  sameRepo: boolean;
  createdAt: string;
  draft: boolean;
  mergeable: boolean | null;
  headSha: string;
  commitCount: number;
  commits: {
    sha: string;
    authorLogin: string | undefined;
    committerLogin: string | undefined;
    verified: boolean;
    message: string;
  }[];
  fileCount: number;
  files: string[];
  checks: Check[];
}

export interface Decision {
  action: 'ignore' | 'merge' | 'wait' | 'stuck';
  reasons: string[];
  packages: string[];
}

const unquote = (value: string) => value.trim().replace(/^(["'])(.*)\1$/, '$2');

const majorOf = (version: string) => /^v?(\d+)(\.|$)/.exec(version)?.[1];

// Dependabot leaves `update-type` out of security update commits, so the versions in the
// message body are the only record of how far each package moved.
function readCommit(message: string): { packages: string[]; major: string[] } | undefined {
  const block = /^---\r?\nupdated-dependencies:\r?\n([\s\S]*?)^\.\.\.\s*$/m.exec(message)?.[1];
  if (!block) return undefined;
  const entries = block
    .split(/^- /m)
    .filter((entry) => entry.trim())
    .map((entry) => ({
      name: unquote(/^\s*dependency-name:(.*)$/m.exec(entry)?.[1] ?? ''),
      updateType: unquote(/^\s*update-type:(.*)$/m.exec(entry)?.[1] ?? ''),
    }));
  if (entries.length === 0 || entries.some((e) => !e.name)) return undefined;

  const moves = [
    ...message.matchAll(
      /^(?:Bumps|Updates) (?:\[([^\]]+)\]\([^)]*\)|`([^`]+)`|(\S+)) from (\S+) to (\S+?)\.?\s*$/gm,
    ),
  ].map((m) => ({ name: m[1] ?? m[2] ?? m[3], from: m[4], to: m[5] }));

  const major = new Set(
    entries.filter((e) => e.updateType.endsWith('semver-major')).map((e) => e.name),
  );
  for (const move of moves) {
    const from = majorOf(move.from);
    const to = majorOf(move.to);
    if (from === undefined || to === undefined) return undefined;
    if (from !== to) major.add(move.name);
  }
  if (entries.some((e) => !moves.some((m) => m.name === e.name))) return undefined;

  return { packages: entries.map((e) => e.name), major: [...major] };
}

const isDependencyFile = (path: string) =>
  path === 'pnpm-lock.yaml' || path === 'package.json' || path.endsWith('/package.json');

export function checkState(checks: Check[], requiredChecks: string[]) {
  const failed: string[] = [];
  const missing: string[] = [];
  const running: string[] = [];
  for (const name of requiredChecks) {
    const runs = checks.filter((c) => c.name === name && c.app === 'github-actions');
    const bad = runs.find((c) => c.status === 'completed' && c.conclusion !== 'success');
    if (bad) failed.push(`required check "${name}" ended as ${bad.conclusion}`);
    else if (runs.length === 0) missing.push(`required check "${name}" is missing`);
    else if (runs.some((c) => c.status !== 'completed')) {
      running.push(`required check "${name}" is pending`);
    }
  }
  return { failed, missing, running };
}

export function decide(pr: PullRequest, requiredChecks: string[], now: Date): Decision {
  const ignore = (reason: string): Decision => ({ action: 'ignore', reasons: [reason], packages: [] });
  if (pr.authorLogin !== DEPENDABOT) return ignore('not opened by Dependabot');
  if (!pr.sameRepo) return ignore('branch is in another repository');
  if (pr.commits.length === 0 || pr.commits.length !== pr.commitCount) {
    return ignore('could not examine every commit');
  }
  // The signature vouches for the committer, not the author, and anyone can set an author.
  // `web-flow` is the committer on commits GitHub itself signs.
  const foreign = pr.commits.some(
    (c) => c.authorLogin !== DEPENDABOT || c.committerLogin !== 'web-flow' || !c.verified,
  );
  if (foreign) return ignore('has a commit that is not a verified Dependabot commit');

  const { failed, missing: waiting, running } = checkState(pr.checks, requiredChecks);
  const stuck: string[] = [];

  const read = pr.commits.map((c) => readCommit(c.message));
  const packages = [...new Set(read.flatMap((r) => r?.packages ?? []))];
  if (read.some((r) => !r)) stuck.push('update metadata could not be read');
  const major = [...new Set(read.flatMap((r) => r?.major ?? []))];
  if (major.length > 0) stuck.push(`major version change: ${major.join(', ')}`);

  if (pr.files.length !== pr.fileCount || !pr.files.every(isDependencyFile)) {
    stuck.push('changes files other than package.json and pnpm-lock.yaml');
  }

  stuck.push(...failed);
  if (pr.draft) waiting.push('is a draft');
  if (pr.mergeable === false) waiting.push('conflicts with main');
  if (pr.mergeable === null) waiting.push('GitHub has not worked out whether it can merge');
  if (pr.commits.at(-1)?.sha !== pr.headSha) waiting.push('head moved while it was being examined');

  if (stuck.length > 0) return { action: 'stuck', reasons: [...stuck, ...running, ...waiting], packages };
  const unmet = [...running, ...waiting];
  if (unmet.length === 0) return { action: 'merge', reasons: [], packages };
  // A running check means Dependabot has just rebased: the PR is being tested, however old it is.
  if (running.length === 0 && now.getTime() - Date.parse(pr.createdAt) > STUCK_AFTER_MS) {
    return { action: 'stuck', reasons: ['open for more than 3 days', ...waiting], packages };
  }
  return { action: 'wait', reasons: unmet, packages };
}
