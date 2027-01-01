// Pure logic for scripts/security-update.ts (PROJ-1350).

import { parseAudit } from './security-release-lib.ts';

/** One vulnerable version of an indirect dependency. */
export interface Finding {
  advisory: string;
  module: string;
  version: string;
  severity: string;
  patched: string;
  /** From the workspace package down to the vulnerable one. */
  path: string[];
}

/** What Dependabot leaves alone. It opens its own pull requests for direct dependencies. */
export const indirectFindings = (auditOutput: string): Finding[] =>
  parseAudit(auditOutput).flatMap((a) =>
    (a.findings ?? []).flatMap(({ version, paths }) => {
      const path = paths[0]?.split('>') ?? [];
      if (path.length < 3) return [];
      const { github_advisory_id: advisory, module_name: module, severity } = a;
      return [{ advisory, module, version, severity, patched: a.patched_versions ?? 'unknown', path }];
    }),
  );

const keys = (findings: Finding[]) =>
  new Set(findings.map((f) => `${f.advisory} ${f.module}@${f.version}`));

/** True if something was fixed and nothing new is vulnerable. */
export function improves(before: Finding[], after: Finding[]): boolean {
  const [was, is] = [keys(before), keys(after)];
  return is.size < was.size && [...is].every((key) => was.has(key));
}

export const fixed = (before: Finding[], after: Finding[]) => {
  const left = keys(after);
  return [...keys(before)].filter((key) => !left.has(key));
};

export const modulesOf = (findings: Finding[]) => [...new Set(findings.map((f) => f.module))];

export const parentsOf = (findings: Finding[], module: string) => [
  ...new Set(findings.filter((f) => f.module === module).map((f) => f.path.at(-2) as string)),
];

export const describe = (f: Finding) =>
  `- ${f.module} ${f.version} (${f.severity}, ${f.advisory}): needs ${f.patched}. Used through ${f.path.join(' > ')}`;

const lockedVersions = (lockfile: string) => {
  const packages = /^packages:\r?\n([\s\S]*?)^\S/m.exec(lockfile)?.[1];
  if (!packages) throw new Error('no packages found in the lockfile');
  return [...packages.matchAll(/^ {2}'?(@?[^@'\s]+)@([^:'\s]+)'?:/gm)].map(([, name, version]) => ({
    name,
    version,
  }));
};

/** The package versions in the new lockfile that the old one doesn't have. */
export function addedVersions(before: string, after: string) {
  const had = new Set(lockedVersions(before).map((p) => `${p.name}@${p.version}`));
  return lockedVersions(after).filter((p) => !had.has(`${p.name}@${p.version}`));
}
