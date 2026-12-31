import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { nearLimitWarning } from './near-limit.ts';

export default class NearLimitReporter implements Reporter {
  onTestEnd(test: TestCase, result: TestResult) {
    if (result.status !== 'passed') return;
    const warning = nearLimitWarning({
      name: test.titlePath().filter(Boolean).join(' > '),
      file: test.location.file,
      line: test.location.line,
      ms: result.duration,
      limitMs: test.timeout,
    });
    if (warning) console.log(warning);
  }
}
