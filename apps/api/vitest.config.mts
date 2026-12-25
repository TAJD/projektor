import { cloudflareTest } from '@cloudflare/vitest-pool-workers'
import { readFileSync } from 'node:fs'
import { configDefaults, defineConfig } from 'vitest/config'

// Wrangler 4 auto-loads a developer's local `apps/api/.dev.vars` into the test
// runtime, which would override the deterministic values in wrangler.test.toml
// (e.g. BOOTSTRAP_SECRET) and break tests for anyone who set up local dev.
// Re-apply wrangler.test.toml's [vars] as miniflare bindings — bindings are
// merged last, so the test config stays authoritative regardless of .dev.vars.
function testTomlVars(): Record<string, string> {
  const toml = readFileSync(new URL('./wrangler.test.toml', import.meta.url), 'utf8')
  const section = toml.split(/^\[/m).find((s) => s.startsWith('vars]'))
  if (!section) return {}
  const vars: Record<string, string> = {}
  for (const line of section.split('\n').slice(1)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*"(.*)"\s*$/)
    if (m) vars[m[1]] = m[2]
  }
  return vars
}

const ciReportDir = process.env.CI_REPORT_DIR

export default defineConfig({
  test: {
    ...(ciReportDir
      ? {
          reporters: [
            'default',
            ['github-actions', { jobSummary: { enabled: false } }],
            ['json', { outputFile: `${ciReportDir}/api.json` }],
          ],
          includeTaskLocation: true,
        }
      : {}),
    // Two projects because they need different runtimes. Behavioural tests run in
    // workerd (the real Worker runtime, D1 bindings, miniflare). Source-parity tests
    // (*.node.test.ts) read the repo's own source files off disk to prove the four
    // tool surfaces agree — workerd has no node:fs, so they can't run there.
    projects: [
      {
        // vitest-pool-workers ≥0.13 (vitest 4) exposes the Workers test runtime as a
        // plugin instead of `poolOptions.workers` / `defineWorkersConfig`.
        plugins: [
          cloudflareTest({
            wrangler: { configPath: './wrangler.test.toml' },
            miniflare: {
              bindings: {
                // wrangler.test.toml is the source of truth for the test env.
                ...testTomlVars(),
                // The dev-only auth bypass must stay OFF in tests even if a
                // developer's .dev.vars sets DEV_USER_EMAIL (wrangler 4 loads
                // .dev.vars into the test runtime). Empty = bypass disabled.
                DEV_USER_EMAIL: '',
              },
              // A real WorkspaceHub Durable Object for the MCP subscription bridge
              // tests. WORKSPACE_HUB itself stays absent from the test env so the
              // existing graceful-degradation tests still see no hub; those tests
              // inject this namespace as env.WORKSPACE_HUB for the duration of a test.
              durableObjects: { TEST_WORKSPACE_HUB: "WorkspaceHub" },
            },
          }),
        ],
        test: {
          name: 'workers',
          include: ['src/**/*.test.ts'],
          // PROJ-637: every test here drives a real Worker over miniflare against D1, so
          // vitest's 5s default is the wrong order of magnitude. The three heaviest tests
          // measure 562ms / 1051ms / 1675ms run in isolation (issues.test.ts PROJ-303 total
          // match count, issues.test.ts chunked enrichment, custom-fields.test.ts chunk-size
          // spanning) but were observed at 5266ms / 5606ms / 15766ms inside the full suite —
          // 3-10x contention on under 2s of real work. So the timeout is set from the loaded
          // figure plus headroom, not from a guess, and it is not hiding a slow query: the
          // isolated measurements are the evidence that the work itself is fast.
          testTimeout: 30_000,
          hookTimeout: 30_000,
          // Spread the defaults: setting `exclude` replaces them wholesale, which
          // would drop node_modules/dist from the ignore list.
          exclude: [...configDefaults.exclude, 'src/**/*.node.test.ts'],
          setupFiles: ['./src/test/setup.ts'],
        },
      },
      {
        test: {
          name: 'node',
          environment: 'node',
          include: ['src/**/*.node.test.ts'],
        },
      },
    ],
    // workerd has no node:inspector, so the v8 coverage provider can't attach —
    // use istanbul (source instrumentation) instead, per @cloudflare/vitest-pool-workers.
    coverage: {
      provider: 'istanbul',
      reporter: ['text', 'html', 'json-summary'],
      include: ['src/**/*.ts'],
      exclude: ['src/test/**'],
      // Ratchet target, not a ceiling — set a bit below the measured baseline
      // (~89% stmts, ~79% branches, ~91% functions, ~92% lines as of PROJ-223)
      // so this gates regressions without blocking on day one.
      thresholds: {
        statements: 85,
        branches: 75,
        functions: 85,
        lines: 88,
      },
    },
    // workerd's unhandled-rejection detector spuriously flags the domain
    // ServiceErrors that MCP tool handlers throw and routes/mcp.ts catches: the
    // `async handler()` wrapper adds a promise-adoption hop the detector races.
    // These are expected — every failing test asserts the resulting JSON-RPC
    // error and passes. Suppress only our discriminated ServiceError kinds;
    // any other unhandled error still fails the run.
    //
    // Must stay at root, not inside the `projects` entry above: vitest 4 only honours
    // onUnhandledError from the root config, and moving it into the workers project
    // silently stops suppressing (224/224 tests pass but the file still fails).
    onUnhandledError(error: Readonly<{ kind?: string }>) {
      const KNOWN = ['validation', 'not_found', 'forbidden', 'conflict']
      if (error?.kind && KNOWN.includes(error.kind)) return false
    },
  },
})
