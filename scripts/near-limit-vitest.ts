import type { Reporter, TestCase } from 'vitest/node';
import { nearLimitWarning } from './near-limit.ts';

export default class NearLimitReporter implements Reporter {
  onTestCaseResult(test: TestCase) {
    if (test.result().state !== 'passed') return;
    const warning = nearLimitWarning({
      name: test.fullName,
      file: test.module.moduleId,
      line: test.location?.line,
      ms: test.diagnostic()?.duration ?? 0,
      limitMs: test.options.timeout ?? test.project.config.testTimeout,
    });
    if (warning) console.log(warning);
  }
}
