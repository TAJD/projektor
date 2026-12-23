// Pure decision logic for scripts/security-release.ts (PROJ-1047).

import { type Check, checkState } from './dependabot-merge-lib.ts';

export interface Advisory {
  id: string;
  module: string;
  severity: string;
}

/** The high and critical advisories in `pnpm audit --json` output. Throws on anything else. */
export function readAudit(output: string): Advisory[] {
  const unreadable = (why: string) => new Error(`pnpm audit output could not be read: ${why}`);
  let audit: {
    error?: { code?: string };
    advisories?: Record<string, { github_advisory_id?: string; module_name: string; severity?: string }>;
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
  return Object.values(audit.advisories).flatMap((a) => {
    if (!a.github_advisory_id || !a.severity) throw unreadable('advisory without id or severity');
    return a.severity === 'high' || a.severity === 'critical'
      ? [{ id: a.github_advisory_id, module: a.module_name, severity: a.severity }]
      : [];
  });
}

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
  openReleasePrs: number[];
  released: Advisory[];
  main: Advisory[];
}): { due: boolean; reason: string } {
  const open = new Set(input.main.map((a) => a.id));
  const fixed = input.released.filter((a) => !open.has(a.id));
  if (fixed.length === 0) {
    return { due: false, reason: `no high or critical advisory fixed since ${input.lastTag}` };
  }
  const list = fixed.map((a) => `${a.id} (${a.module}, ${a.severity})`).join(', ');
  const no = (why: string) => ({ due: false, reason: `${why}; fixed since ${input.lastTag}: ${list}` });
  if (input.openReleasePrs.length > 0) {
    return no(`release PR #${input.openReleasePrs.join(', #')} is already open`);
  }
  if (compareVersions(input.mainVersion, input.lastTag) > 0) {
    return no(`main is already at ${input.mainVersion}, so a release is under way`);
  }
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
