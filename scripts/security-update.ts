// Fixes vulnerable indirect dependencies, which Dependabot mostly can't (PROJ-1350).
// Run by .github/workflows/dependabot-merge.yml.
//
//   node scripts/security-update.ts update <result.json>   changes pnpm-lock.yaml only
//   node scripts/security-update.ts ticket <result.json>   files what is left, once
//
// `ticket` files nothing unless DRY_RUN is exactly "false".

import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileTicket, report, ticketExists } from './automation-api.ts';
import {
  addedVersions,
  describe,
  type Finding,
  fixed,
  improves,
  indirectFindings,
  modulesOf,
  parentsOf,
} from './security-update-lib.ts';

const LOCKFILE = 'pnpm-lock.yaml';
// Nobody reviews these merges, so leave time for a hijacked release to be noticed.
const MIN_AGE_MINUTES = 3 * 24 * 60;

const env = process.env;
const dryRun = env.DRY_RUN !== 'false';

const pnpm = (...args: string[]) =>
  spawnSync(`pnpm ${args.map((a) => `"${a}"`).join(' ')}`, {
    shell: true,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });

// pnpm exits 1 when it finds advisories, so only the output says whether it worked.
const audit = () => indirectFindings(pnpm('audit', '--json').stdout);

async function isTooNew({ name, version }: { name: string; version: string }) {
  const res = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2F')}`);
  if (!res.ok) throw new Error(`npm registry answered ${res.status} for ${name}`);
  const { time } = (await res.json()) as { time: Record<string, string> };
  return Date.now() - Date.parse(time[version]) < MIN_AGE_MINUTES * 60_000;
}

const heldBack = new Set<string>();

/**
 * Moves packages within the ranges already allowed. Runs none of their code.
 * False if that would bring in a version that is too new.
 */
async function updateLockfile(packages: string[]): Promise<boolean> {
  const before = readFileSync(LOCKFILE, 'utf8');
  for (;;) {
    const { status, stdout, stderr } = pnpm(
      'update',
      '--recursive',
      '--no-save',
      '--lockfile-only',
      '--depth=Infinity',
      // For every package, pnpm would also refuse recent versions that main already has.
      ...(heldBack.size > 0
        ? [
            `--config.minimum-release-age=${MIN_AGE_MINUTES}`,
            ...['*', ...[...heldBack].map((name) => `!${name}`)].map(
              (name) => `--config.minimum-release-age-exclude=${name}`,
            ),
          ]
        : []),
      ...packages,
    );
    if (status !== 0) {
      if (/ERR_PNPM_NO_MATCHING_VERSION.* published by /.test(stdout + stderr)) return false;
      throw new Error(`pnpm update ${packages.join(' ')} failed:\n${stdout}${stderr}`);
    }
    const added = addedVersions(before, readFileSync(LOCKFILE, 'utf8'));
    const ages = await Promise.all(added.map(isTooNew));
    const tooNew = added.filter((_, i) => ages[i]).map((p) => p.name);
    if (tooNew.length === 0) return true;
    if (tooNew.every((name) => heldBack.has(name))) return false;
    for (const name of tooNew) heldBack.add(name);
    writeFileSync(LOCKFILE, before);
  }
}

interface Result {
  fixed: string[];
  left: Finding[];
}

async function update(resultFile: string) {
  const start = audit();
  let current = start;
  const tooNew = new Set<string>();
  for (const module of modulesOf(start)) {
    // A parent that pins an exact version has to move too.
    for (const packages of [[module], [module, ...parentsOf(start, module)]]) {
      if (!current.some((f) => f.module === module)) break;
      const before = readFileSync(LOCKFILE, 'utf8');
      if (await updateLockfile(packages)) {
        const after = audit();
        if (improves(current, after)) {
          current = after;
          continue;
        }
      } else {
        tooNew.add(module);
      }
      writeFileSync(LOCKFILE, before);
    }
  }

  const result: Result = {
    fixed: fixed(start, current),
    left: current.filter((f) => !tooNew.has(f.module)),
  };
  writeFileSync(resultFile, JSON.stringify(result));
  report('## Security fixes for indirect dependencies');
  report(result.fixed.length > 0 ? 'Fixed:' : 'Nothing fixed.');
  for (const key of result.fixed) report(`- ${key}`);
  if (current.length > 0) report('Left:');
  for (const finding of current) report(describe(finding));
  if (tooNew.size > 0) {
    report(`Less than 3 days old, tried again on the next run: ${[...tooNew].join(', ')}.`);
  }
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `changed=${result.fixed.length > 0}\n`);
}

async function ticket(resultFile: string) {
  const { left } = JSON.parse(readFileSync(resultFile, 'utf8')) as Result;
  const isNew = await Promise.all(left.map(async (f) => !(await ticketExists(f.advisory))));
  const unfiled = left.filter((_, i) => isNew[i]);
  if (unfiled.length === 0) return report('Nothing new to file.');
  const names = modulesOf(unfiled).join(', ');
  if (dryRun) return report(`Would file a ticket for ${names}.`);
  const urgent = unfiled.some((f) => f.severity === 'high' || f.severity === 'critical');
  const ref = await fileTicket(
    `Security fixes that need a decision: ${names}`,
    [
      'No version within the ranges our packages allow fixes these. Each needs its parent',
      'updated, an override in the root `package.json`, or a decision to accept the risk.',
      '',
      ...unfiled.map(describe),
      '',
      'Closing this ticket is enough to stop it being filed again for the same advisories.',
    ],
    urgent ? 'high' : 'medium',
  );
  report(`Filed ${ref} for ${names}.`);
}

const [name, resultFile] = process.argv.slice(2);
const command = { update, ticket }[name as 'update' | 'ticket'];
if (!command || !resultFile) throw new Error('usage: security-update.ts update|ticket <result.json>');
await command(resultFile);
