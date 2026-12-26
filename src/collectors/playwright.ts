export type Outcome = 'passed' | 'failed' | 'flaky' | 'skipped' | 'expected-failure';

export interface E2eTest {
  title: string;
  /** 先頭の @ を除いたタグ。 */
  tags: string[];
  /** testDir からの相対パス。 */
  file: string;
  line: number;
  outcome: Outcome;
}

interface Test {
  status?: string;
  expectedStatus?: string;
  results?: { status?: string }[];
}
interface Suite {
  title: string;
  file?: string;
  suites?: Suite[];
  specs?: { title: string; tags?: string[]; file: string; line: number; tests?: Test[] }[];
}
interface Report {
  config?: { rootDir?: string };
  suites?: Suite[];
  errors?: { message?: string }[];
}

export function parsePlaywright(json: string): { rootDir: string; tests: E2eTest[] } {
  const report = JSON.parse(json) as Report;
  if (!Array.isArray(report.suites) || !report.config?.rootDir) throw new Error('Playwright の JSON の形ではありません');
  // 読み込みに失敗したテストファイルは suites に現れない
  if (report.errors && report.errors.length > 0) {
    throw new Error(`テストの実行に失敗しています: ${(report.errors[0]!.message ?? '').split('\n')[0]}`);
  }
  const collect = (suite: Suite, path: string[]): E2eTest[] => [
    ...(suite.specs ?? []).map((s) => ({
      title: [...path, s.title].join(' > '),
      tags: (s.tags ?? []).map((t) => t.replace(/^@/, '')),
      file: s.file,
      line: s.line,
      outcome: worst((s.tests ?? []).map(outcomeOf)),
    })),
    ...(suite.suites ?? []).flatMap((child) => collect(child, [...path, child.title])),
  ];
  return { rootDir: report.config.rootDir, tests: report.suites.flatMap((s) => collect(s, [])) };
}

/** レポートの ok は、スキップや test.fail() でも true になるため使わない。 */
function outcomeOf(test: Test): Outcome {
  if (test.status === 'skipped') return 'skipped';
  if (test.status === 'flaky') return 'flaky';
  if (test.status !== 'expected') return 'failed';
  if (test.expectedStatus !== 'passed') return 'expected-failure';
  return test.results?.some((r) => r.status === 'passed') ? 'passed' : 'skipped';
}

/** 複数のブラウザで実行した場合は、最も悪い結果を採る。 */
function worst(outcomes: Outcome[]): Outcome {
  const order: Outcome[] = ['failed', 'expected-failure', 'flaky', 'skipped', 'passed'];
  return order.find((o) => outcomes.includes(o)) ?? 'skipped';
}
