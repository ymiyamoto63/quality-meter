import { parseJunit } from './junit.js';
import { readPlaywright } from './playwright.js';
import type { RunFormat } from '../config.js';

/** テスト 1 件の、実行ごとの成否。止めたテストと、失敗を期待するテストは含まない。 */
export interface TestRuns {
  name: string;
  passed: boolean[];
}

export const parseRuns: Record<RunFormat, (text: string) => TestRuns[]> = {
  'playwright-json': (json) => readPlaywright(json, (title, spec) => (spec.tests ?? []).filter((t) => t.expectedStatus === 'passed').map((t) => ({
    name: [t.projectName ?? '', spec.file, title].join(' > '),
    passed: (t.results ?? []).filter((r) => r.status !== 'skipped' && r.status !== 'interrupted').map((r) => r.status === 'passed'),
  }))).found,
  'junit-xml': (xml) => {
    // 入力だけが違うテストは同じ名前になるため、何番目かで見分ける
    const seen = new Map<string, number>();
    return parseJunit(xml).flatMap((t) => {
      const base = `${t['@classname'] ?? ''}.${t['@name']}`;
      const nth = (seen.get(base) ?? 0) + 1;
      seen.set(base, nth);
      if (t.skipped !== undefined) return [];
      const failed = t.failure !== undefined || t.error !== undefined;
      // Surefire は、再実行で合格したテストの失敗を flakyFailure に残す
      const retried = t.flakyFailure !== undefined || t.flakyError !== undefined;
      return [{ name: nth === 1 ? base : `${base} #${nth}`, passed: retried ? [false, true] : [!failed] }];
    });
  },
};
