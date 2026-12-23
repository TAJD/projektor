// Decides whether release.yml may publish without the manual approval (PROJ-1047), and
// writes `auto` to GITHUB_OUTPUT. It reads git, GitHub and the npm registry; it installs
// and runs nothing from the release. A local run, for a tag already pushed:
//
//   GH_TOKEN=$(gh auth token) GITHUB_REPOSITORY=<owner>/<repo> GITHUB_EVENT_NAME=push \
//     GITHUB_REF_TYPE=tag GITHUB_REF_NAME=v1.2.3 node scripts/release-approval.ts

import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { github, report } from './automation-api.ts';
import { type Change, decide, type Packument } from './release-approval-lib.ts';
import { audit, git } from './security-audit.ts';

const env = process.env;

async function download(url: string) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`the npm registry answered ${res.status}`);
  return res;
}

function changes(from: string, to: string): Change[] {
  const fields = git('diff', '--raw', '--no-renames', '-z', from, to).split('\0');
  const found: Change[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [oldMode, newMode, , , status] = fields[i].slice(1).split(' ');
    found.push({ path: fields[i + 1], status, oldMode, newMode });
  }
  return found;
}

const { auto, rules } = await decide({
  event: env.GITHUB_EVENT_NAME ?? '',
  refType: env.GITHUB_REF_TYPE ?? '',
  tag: env.GITHUB_REF_NAME ?? '',
  now: new Date(),
  tags: () => git('tag', '--list').split(/\r?\n/),
  onMain: (ref) => {
    const { status } = spawnSync('git', ['merge-base', '--is-ancestor', ref, 'origin/main']);
    if (status !== 0 && status !== 1) throw new Error('git could not compare the tag with main');
    return status === 0;
  },
  // Drafts are not found by this call, so anything it returns was published.
  published: async (tag) => (await github<{ draft: boolean }>(`/releases/tags/${tag}`)).draft === false,
  // GitHub records a deployment for every job that names an environment.
  autoDeployments: () => github('/deployments?environment=security-release&per_page=100'),
  changes,
  show: (ref, path) => git('show', `${ref}:${path}`),
  audit,
  packument: async (name) =>
    (await download(`https://registry.npmjs.org/${name.replace('/', '%2F')}`)).json() as Promise<Packument>,
  tarball: async (url) => Buffer.from(await (await download(url)).arrayBuffer()),
});

report('## Release approval');
for (const r of rules) report(`- **${r.pass ? 'PASS' : 'FAIL'}** ${r.name}: ${r.reason}`);
report('');
report(
  auto
    ? 'Result: every rule passes, so this release does not need approval.'
    : 'Result: this release needs approval.',
);
if (env.AUTO_SECURITY_RELEASE !== 'true') {
  report('The switch `AUTO_SECURITY_RELEASE` is off: it waits for approval whatever the result.');
}
if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `auto=${auto}\n`);
