export type SuiteKey = 'db' | 'api' | 'web';

export interface CheckDef {
  id: string;
  title: string;
  what: string;
  why: string;
  suite?: SuiteKey;
}

export const CHECKS: CheckDef[] = [
  {
    id: 'gen_docs',
    title: 'Generated docs are up to date',
    what: 'Regenerates the MCP tool catalogue, OpenAPI spec, workflow spec, playbooks and search index from the code and checks nothing changed.',
    why: 'Agents and readers rely on these files; a stale copy describes tools that do not match the API being shipped.',
  },
  {
    id: 'lint',
    title: 'Lint and formatting',
    what: 'Biome checks formatting, unsafe patterns and accessibility rules across the whole repository.',
    why: 'Keeps the code base consistent and catches common mistakes before review.',
  },
  {
    id: 'type_check',
    title: 'Type-check',
    what: 'TypeScript and Astro compile every package without emitting.',
    why: 'Catches mismatches between the API, the web app and shared packages before they reach runtime.',
  },
  {
    id: 'db_tests',
    title: 'Database migrations',
    what: 'Applies every migration in order to a fresh SQLite database and checks the resulting schema.',
    why: 'Migrations run against the production database before the new code goes live; a broken one blocks the deploy.',
    suite: 'db',
  },
  {
    id: 'api_tests',
    title: 'API behaviour',
    what: 'Runs the API inside the real Workers runtime against D1, KV and R2: REST routes, MCP tools, permissions and workspace isolation, plus checks that REST, MCP and the docs describe the same operations.',
    why: 'This is what users and agents call. Permission or isolation bugs here would expose one workspace to another.',
    suite: 'api',
  },
  {
    id: 'web_tests',
    title: 'Web interface',
    what: 'Renders the Preact islands in jsdom and drives them: forms, pickers, filters, issue views and their API calls.',
    why: 'Catches broken screens and wrong requests without needing a browser.',
    suite: 'web',
  },
  {
    id: 'build_web',
    title: 'Web build',
    what: 'Builds the production web app.',
    why: 'The release artifact ships this build.',
  },
  {
    id: 'build_api',
    title: 'API build',
    what: 'Bundles the production Worker.',
    why: 'The release artifact ships this bundle.',
  },
  {
    id: 'bundle_budget',
    title: 'Bundle size',
    what: 'Compares the size of every built JavaScript chunk with the checked-in baseline.',
    why: 'Keeps pages fast to load: code that loads on every page view may not grow past the tolerance unnoticed.',
  },
  {
    id: 'build_docs',
    title: 'Docs site build',
    what: 'Builds the documentation site.',
    why: 'The docs are published from main; a broken build would stop them updating.',
  },
];

export const SUITES: Record<SuiteKey, { title: string; how: string; config?: string }> = {
  db: {
    title: 'Database migrations',
    how: 'Runs in Node with its built-in SQLite. Each test builds a database from the migrations in `packages/db/migrations` and checks tables, indexes and data fixes.',
  },
  api: {
    title: 'API behaviour',
    how: "Runs in workerd, Cloudflare's Worker runtime, through miniflare, with a fresh D1 database, KV and R2 for each test file. Tests call the API the way clients do, over REST and MCP, as different users and agents. A second group runs in Node and reads the source to check that every operation is exposed the same way over REST and MCP and in the docs.",
    config: 'apps/api/vitest.config.mts',
  },
  web: {
    title: 'Web interface',
    how: 'Runs in Node with jsdom. Each test renders a Preact island with a stubbed API, interacts with it as a user would, and checks what it shows and which requests it sends.',
    config: 'apps/web/vitest.config.ts',
  },
};

export interface VitestAssertion {
  ancestorTitles: string[];
  title: string;
  fullName: string;
  status: string;
  failureMessages?: string[];
  location?: { line: number; column: number } | null;
}

export interface VitestFileResult {
  name: string;
  status: string;
  startTime?: number;
  endTime?: number;
  message?: string;
  assertionResults: VitestAssertion[];
}

export interface VitestJson {
  numTotalTests: number;
  numPassedTests: number;
  numFailedTests: number;
  numPendingTests: number;
  numTodoTests: number;
  startTime: number;
  success: boolean;
  testResults: VitestFileResult[];
}

export type CoverageMetric = 'lines' | 'statements' | 'functions' | 'branches';

export interface CoverageSummary {
  total: Record<CoverageMetric, { pct: number }>;
}

export interface ReportInput {
  run: {
    eventName: string;
    refType: string;
    refName: string;
    ref: string;
    sha: string;
    repository: string;
    serverUrl: string;
    workspacePath: string;
  };
  steps: Record<string, { outcome?: string } | undefined>;
  suites: Partial<Record<SuiteKey, { results?: VitestJson; coverage?: CoverageSummary }>>;
  bundleMarkdown?: string;
}

const RESULT_LABEL: Record<string, string> = {
  success: '✅ Passed',
  failure: '❌ Failed',
  cancelled: '⚪ Cancelled',
  skipped: '⏭️ Not run',
};

const count = (n: number) => n.toLocaleString('en-GB');

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

function relPath(abs: string, workspacePath: string): string {
  const norm = abs.replace(/\\/g, '/');
  const root = workspacePath.replace(/\\/g, '/').replace(/\/?$/, '/');
  return norm.startsWith(root) ? norm.slice(root.length) : norm;
}

function heading(run: ReportInput['run']): string[] {
  const pr = run.ref.match(/^refs\/pull\/(\d+)\//)?.[1];
  const commit = `[\`${run.sha.slice(0, 7)}\`](${run.serverUrl}/${run.repository}/commit/${run.sha})`;
  if (run.refType === 'tag') {
    return [
      `# Release gate for ${run.refName}`,
      `These checks run before the ${run.refName} release is built. The release artifact is built and published only if every check passes. Commit ${commit}.`,
    ];
  }
  if (pr) {
    return [
      `# Checks for pull request #${pr}`,
      `These checks must pass before the pull request can merge into main. Releases run the same checks again. Commit ${commit}.`,
    ];
  }
  return [`# Checks for ${run.refName}`, `Commit ${commit}.`];
}

function suiteResultCell(outcome: string, results: VitestJson | undefined): string {
  const label = RESULT_LABEL[outcome] ?? outcome;
  if (!results) return label;
  const parts = [`${count(results.numPassedTests)} passed`];
  if (results.numFailedTests) parts.push(`${count(results.numFailedTests)} failed`);
  return `${label}: ${parts.join(', ')}`;
}

function failureLines(files: VitestFileResult[], input: ReportInput): string[] {
  const blobBase = `${input.run.serverUrl}/${input.run.repository}/blob/${input.run.sha}`;
  const items: string[] = [];
  for (const file of files) {
    const path = relPath(file.name, input.run.workspacePath);
    const failed = file.assertionResults.filter((a) => a.status === 'failed');
    if (!failed.length && file.status === 'failed') {
      const reason = (file.message ?? 'The file failed before its tests ran.').split('\n')[0];
      items.push(`- [\`${path}\`](${blobBase}/${path}): ${reason}`);
    }
    for (const a of failed) {
      const line = a.location?.line;
      const link = `[\`${path}${line ? `:${line}` : ''}\`](${blobBase}/${path}${line ? `#L${line}` : ''})`;
      const reason = (a.failureMessages?.[0] ?? '').split('\n')[0].trim();
      items.push(`- **${a.fullName}** in ${link}${reason ? `\n  > ${reason}` : ''}`);
    }
  }
  return items;
}

function suiteSection(key: SuiteKey, input: ReportInput): string[] {
  const def = SUITES[key];
  const data = input.suites[key];
  const results = data?.results;
  const outcome = input.steps[CHECKS.find((c) => c.suite === key)?.id ?? '']?.outcome;
  const files = results?.testResults ?? [];
  const lines: string[] = [
    results
      ? `## ${def.title}: ${count(results.numTotalTests)} tests in ${count(files.length)} files`
      : `## ${def.title}`,
    def.how,
  ];
  if (!results) {
    lines.push(
      outcome === 'failure'
        ? '_The suite failed before it recorded any results; see the step log._'
        : '_Not run, because an earlier check failed._',
    );
    return lines;
  }

  const end = Math.max(results.startTime, ...files.map((f) => f.endTime ?? 0));
  lines.push(
    [
      `Passed ${count(results.numPassedTests)}`,
      `Failed ${count(results.numFailedTests)}`,
      `Skipped ${count(results.numPendingTests + results.numTodoTests)}`,
      `Took ${duration(end - results.startTime)}`,
    ].join(' · '),
  );
  if (data?.coverage && def.config) {
    const t = data.coverage.total;
    const metrics: CoverageMetric[] = ['lines', 'statements', 'functions', 'branches'];
    lines.push(
      `Code covered: ${metrics.map((m) => `${m} ${t[m].pct.toFixed(1)}%`).join(' · ')}. ` +
        `The check fails if any of these falls below the floor set in \`${def.config}\`.`,
    );
  }

  const failures = failureLines(files, input);
  if (failures.length) lines.push('### Failures', failures.join('\n'));

  const rows = files
    .map((f) => {
      const path = relPath(f.name, input.run.workspacePath);
      const groups = [...new Set(f.assertionResults.map((a) => a.ancestorTitles[0] ?? a.title))];
      const shown = groups.slice(0, 4).join('; ') + (groups.length > 4 ? `; +${groups.length - 4} more` : '');
      return { path, row: `| \`${path}\` | ${f.assertionResults.length} | ${cell(shown)} |` };
    })
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((r) => r.row);
  lines.push(
    `<details><summary>What the ${count(files.length)} test files cover</summary>\n\n` +
      `| File | Tests | Covers |\n| --- | ---: | --- |\n${rows.join('\n')}\n\n</details>`,
  );
  return lines;
}

export function renderReport(input: ReportInput): string {
  const out: string[] = heading(input.run);

  const results = CHECKS.map((c) => ({ check: c, outcome: input.steps[c.id]?.outcome ?? 'skipped' }));
  const failed = results.filter((r) => r.outcome === 'failure');
  const notRun = results.filter((r) => r.outcome !== 'success' && r.outcome !== 'failure');
  if (!failed.length && !notRun.length) {
    out.push(`**✅ All ${results.length} checks passed.**`);
  } else {
    const parts: string[] = [];
    if (failed.length) {
      parts.push(
        `❌ ${failed.length} of ${results.length} checks failed: ${failed.map((r) => r.check.title).join(', ')}`,
      );
    }
    if (notRun.length) parts.push(`${notRun.length} did not run`);
    out.push(`**${parts.join('. ')}.**`);
  }

  const table = results.map(({ check, outcome }) => {
    const result = check.suite
      ? suiteResultCell(outcome, input.suites[check.suite]?.results)
      : (RESULT_LABEL[outcome] ?? outcome);
    return `| **${check.title}** | ${cell(check.what)} | ${cell(check.why)} | ${result} |`;
  });
  out.push(`| Check | What it does | Why it matters | Result |\n| --- | --- | --- | --- |\n${table.join('\n')}`);

  for (const key of ['db', 'api', 'web'] as SuiteKey[]) out.push(...suiteSection(key, input));

  if (input.bundleMarkdown) {
    out.push(
      '## Bundle size',
      'Sizes are gzip. "Initial" chunks load with the page; "lazy" chunks load only when a feature needs them. ' +
        'The check fails if a chunk grows by more than 2% or 1 KiB over the baseline in `bundle-budget.json`, ' +
        'or if a new chunk joins the initial load. An intended increase is accepted by updating that file in the pull request.',
      input.bundleMarkdown.trim(),
    );
  }
  return `${out.join('\n\n')}\n`;
}
