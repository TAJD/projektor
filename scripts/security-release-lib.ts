// Pure decision logic for scripts/security-release.ts (PROJ-1047).

import { type Check, checkState } from './dependabot-merge-lib.ts';

export interface Advisory {
  id: string;
  module: string;
  severity: string;
}

interface RawAdvisory {
  github_advisory_id: string;
  module_name: string;
  severity: string;
  patched_versions?: string;
  findings?: { version: string; paths: string[] }[];
}

/** Every advisory in `pnpm audit --json` output. Throws on anything else. */
export function parseAudit(output: string): RawAdvisory[] {
  const unreadable = (why: string) => new Error(`pnpm audit output could not be read: ${why}`);
  let audit: {
    error?: { code?: string };
    advisories?: Record<string, Partial<RawAdvisory>>;
    metadata?: { totalDependencies?: number };
  };
  try {
    audit = JSON.parse(output);
  } catch {
    throw unreadable('not JSON');
  }
  if (audit?.error) throw unreadable(`pnpm reported ${audit.error.code ?? 'an error'}`);
  if (!audit?.advisories || !audit.metadata?.totalDependencies) {
    throw unreadable('no advisories or no dependencies');
  }
  return Object.values(audit.advisories).map((a) => {
    if (!a.github_advisory_id || !a.severity) throw unreadable('advisory without id or severity');
    return a as RawAdvisory;
  });
}

/** The high and critical advisories in `pnpm audit --json` output. Throws on anything else. */
export const readAudit = (output: string): Advisory[] =>
  parseAudit(output)
    .filter((a) => a.severity === 'high' || a.severity === 'critical')
    .map((a) => ({ id: a.github_advisory_id, module: a.module_name, severity: a.severity }));

/**
 * The lockfile without the docs site, which a release does not pack (scripts/build-release.sh).
 * The audit's paths can't be filtered instead: it names only one path to each version, so a
 * version the app shares with the docs can look like the docs' alone.
 */
export const withoutDocs = (lockfile: string) =>
  lockfile.replace(/^ {2}apps\/docs:\r?\n(?:(?: {4}.*)?\r?\n)*/m, '');

const RELEASE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

const compareVersions = (a: string, b: string) => {
  const parts = (v: string) => v.replace(/^v/, '').split(/[.-]/, 3).map(Number);
  const [x, y] = [parts(a), parts(b)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

export const latestRelease = (tags: string[]) =>
  tags.filter((t) => RELEASE_TAG.test(t)).sort(compareVersions).at(-1);

export function releaseDue(input: {
  lastTag: string;
  mainVersion: string;
  openReleasePrs: { number: number; ticketed: boolean }[];
  released: Advisory[];
  main: Advisory[];
}): { due: boolean; blocked?: true; reason: string } {
  // Both would otherwise stop every later release without anyone being told.
  const blocked = (reason: string) => ({ due: false, blocked: true as const, reason });
  const unticketed = input.openReleasePrs.filter((p) => !p.ticketed).map((p) => `#${p.number}`);
  if (unticketed.length > 0) {
    return blocked(`release PR ${unticketed.join(', ')} is open and not ticketed: merge or close it`);
  }
  const prs = input.openReleasePrs.map((p) => `#${p.number}`).join(', ');
  if (!prs && compareVersions(input.mainVersion, input.lastTag) > 0) {
    return blocked(
      `main is at ${input.mainVersion}, ahead of ${input.lastTag}, with no release PR open: was it never tagged?`,
    );
  }
  const open = new Set(input.main.map((a) => a.id));
  const fixed = input.released.filter((a) => !open.has(a.id));
  if (fixed.length === 0) {
    return { due: false, reason: `no high or critical advisory fixed since ${input.lastTag}` };
  }
  const list = fixed.map((a) => `${a.id} (${a.module}, ${a.severity})`).join(', ');
  const no = (why: string) => ({ due: false, reason: `${why}; fixed since ${input.lastTag}: ${list}` });
  if (prs) return no(`release PR ${prs} is already open`);
  return { due: true, reason: `fixed since ${input.lastTag}: ${list}` };
}

export function releasePrState(
  pr: { headSha: string; checks: Check[] },
  examinedSha: string,
  requiredChecks: string[],
): { action: 'merge' | 'wait' | 'stuck'; reasons: string[] } {
  if (pr.headSha !== examinedSha) {
    return { action: 'stuck', reasons: ['the branch moved after the release PR was opened'] };
  }
  const { failed, missing, running } = checkState(pr.checks, requiredChecks);
  if (failed.length > 0) return { action: 'stuck', reasons: failed };
  const unmet = [...missing, ...running];
  return { action: unmet.length > 0 ? 'wait' : 'merge', reasons: unmet };
}

export const renameUnreleased = (markdown: string, version: string) =>
  markdown.replace(/^## Unreleased[ \t]*$/m, `## v${version}`);
