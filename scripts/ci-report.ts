import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type CoverageSummary, renderReport, type SuiteKey, type VitestJson } from './ci-report-lib.ts';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const reportDir = process.env.CI_REPORT_DIR ?? join(repoRoot, '.ci-report');

function readJson<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch (err) {
    console.error(`ci-report: could not read ${path}: ${(err as Error).message}`);
    return undefined;
  }
}

const coveragePaths: Partial<Record<SuiteKey, string>> = {
  api: join(repoRoot, 'apps/api/coverage/coverage-summary.json'),
  web: join(repoRoot, 'apps/web/coverage/coverage-summary.json'),
};

const suites = Object.fromEntries(
  (['db', 'api', 'web'] as SuiteKey[]).map((key) => {
    const coveragePath = coveragePaths[key];
    return [
      key,
      {
        results: readJson<VitestJson>(join(reportDir, `${key}.json`)),
        coverage: coveragePath ? readJson<CoverageSummary>(coveragePath) : undefined,
      },
    ];
  }),
);

const bundlePath = join(reportDir, 'bundle.md');
const markdown = renderReport({
  run: {
    eventName: process.env.GITHUB_EVENT_NAME ?? '',
    refType: process.env.GITHUB_REF_TYPE ?? '',
    refName: process.env.GITHUB_REF_NAME ?? 'local',
    ref: process.env.GITHUB_REF ?? '',
    sha: process.env.GITHUB_SHA ?? '0000000',
    repository: process.env.GITHUB_REPOSITORY ?? '',
    serverUrl: process.env.GITHUB_SERVER_URL ?? 'https://github.com',
    workspacePath: process.env.GITHUB_WORKSPACE ?? repoRoot,
  },
  steps: JSON.parse(process.env.STEPS_JSON || '{}'),
  suites,
  bundleMarkdown: existsSync(bundlePath) ? readFileSync(bundlePath, 'utf8') : undefined,
});

const summaryPath = process.env.GITHUB_STEP_SUMMARY;
if (summaryPath) appendFileSync(summaryPath, markdown);
else process.stdout.write(markdown);
