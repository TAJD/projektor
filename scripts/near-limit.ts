import { relative, resolve } from 'node:path';

// Test runners start in apps/<name>. Playwright loads this as CommonJS, so no import.meta.
const repoRoot = resolve('../..');

export interface TimedTest {
  name: string;
  file: string;
  line?: number;
  ms: number;
  limitMs: number;
}

/** GitHub warning for a passing test that used over half its time limit; undefined if it didn't. */
export function nearLimitWarning(t: TimedTest): string | undefined {
  if (!t.limitMs || t.ms <= t.limitMs / 2) return undefined;
  const file = relative(repoRoot, t.file).replace(/\\/g, '/');
  const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  const message = `"${t.name}" took ${secs(t.ms)} of its ${secs(t.limitMs)} limit. Make the test do less; don't raise the limit.`;
  const escaped = message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  return `::warning file=${file}${t.line ? `,line=${t.line}` : ''},title=Test near its time limit::${escaped}`;
}
