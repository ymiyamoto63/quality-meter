import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { measureFunctions } from '../src/collectors/complexity.js';
import { parseRuns } from '../src/collectors/testRuns.js';
import { parseConfig } from '../src/config.js';
import { toHtml } from '../src/reportHtml.js';
import { analyze } from '../src/trends/analyze.js';
import { collectDeployments, countDeployments, type Deployment } from '../src/trends/deployments.js';
import { addToHistory, readHistory, type TrendRecord } from '../src/trends/history.js';
import { toTrendHtml, trendMarkdown } from '../src/trends/html.js';
import { measureTrends } from '../src/trends/record.js';

const about = { app: 'my-app', title: '品質', createdAt: new Date('2026-12-26T05:30:00Z') };
const sizes = (file: string, text: string) => measureFunctions(file, text).map((f) => [f.name, f.complexity, f.lines]);

describe('関数の複雑度', () => {
  test('TypeScript の分岐を数え、内側の関数は分ける', () =>
    expect(sizes('a.ts', `
function f(a: number) {
  // コメントだけの行は数えない

  if (a > 0 && a < 9) return 1;
  const g = (b?: string) => b ?? 'x';
  switch (a) { case 1: return 2; case 2: return 3; default: return a ? 1 : 0; }
}`).sort()).toEqual([['f', 6, 5], ['g', 2, 1]]));

  test('Java のラムダはメソッドに含める', () =>
    expect(sizes('A.java', `class A {
  A() { }
  int f(int a) {
    for (int i = 0; i < a; i++) { run(() -> a > 1 || a < 0); }
    return switch (a) { case 1, 2 -> 1; default -> 0; };
  }
}`)).toEqual([['A', 1, 1], ['f', 4, 4]]));

  test('Vue は script の中だけを、元の行番号で数える', () =>
    expect(measureFunctions('a.vue', '<template>\n<p v-if="a" />\n</template>\n<script setup lang="ts">\nfunction f() { return a ? 1 : 2 }\n</script>\n'))
      .toEqual([{ name: 'f', line: 5, complexity: 2, lines: 1 }]));
});

describe('テストの繰り返し', () => {
  test('JUnit は、同じ名前のテストを順番で見分け、止めたテストを除く', () =>
    expect(parseRuns['junit-xml'](`<testsuite><testcase classname="A" name="t"/><testcase classname="A" name="t"><failure/></testcase>
      <testcase classname="A" name="s"><skipped/></testcase><testcase classname="A" name="r"><flakyFailure/></testcase></testsuite>`))
      .toEqual([{ name: 'A.t', passed: [true] }, { name: 'A.t #2', passed: [false] }, { name: 'A.r', passed: [false, true] }]));

  test('Playwright は、再実行を含むすべての結果を読み、失敗を期待するテストを除く', () => {
    const t = (expectedStatus: string, ...results: string[]) => ({ expectedStatus, projectName: 'c', results: results.map((status) => ({ status })) });
    const json = JSON.stringify({ config: { rootDir: '/x' }, suites: [{ title: 'a.ts', specs: [
      { title: 't', file: 'a.ts', line: 1, tests: [t('passed', 'timedOut', 'passed'), t('failed', 'failed')] },
      { title: 's', file: 'a.ts', line: 2, tests: [t('skipped', 'skipped')] },
    ] }] });
    expect(parseRuns['playwright-json'](json)).toEqual([{ name: 'c > a.ts > t', passed: [false, true] }]);
  });
});

describe('デプロイ', () => {
  const deployments: Deployment[] = [
    { at: '2026-11-01T00:00:00Z', commit: 'a', failed: true },
    { at: '2026-12-10T00:00:00Z', commit: 'b', failed: false, rework: false },
    { at: '2026-12-11T00:00:00Z', commit: 'c', failed: false, rework: true },
    { at: '2026-12-12T00:00:00Z', commit: 'd', failed: true },
    { at: '2026-12-30T00:00:00Z', commit: 'e', failed: false, rework: true },
  ];
  test('直近 28 日だけを数え、障害対応が続いたデプロイも失敗とする', () =>
    expect(countDeployments(deployments, new Date('2026-12-26T00:00:00Z')))
      .toEqual({ days: 28, total: 3, failed: 2, rework: { count: 1, total: 2 } }));

  const config = { workflow: 'deploy.yml', step: 'switch', reworkLabel: 'hotfix', path: 'd.json' };
  const git = { commitsBetween: (from: string, to: string) => [{ sha: `${from}${to}`, subject: to === 'c' ? 'Revert "x"' : 'x' }] };
  const api = (labels: string[]) => (url: string) => {
    if (url === 'actions/workflows/deploy.yml/runs') {
      return { workflow_runs: ['d', 'c', 'skipped', 'b', 'a'].map((head_sha, i) => ({
        id: head_sha, head_sha, created_at: `2026-12-0${9 - i}T00:00:00Z`, status: 'completed', conclusion: head_sha === 'b' ? 'failure' : 'success',
      })) };
    }
    if (url.startsWith('actions/runs/')) return { jobs: [{ steps: [{ name: 'switch', conclusion: url.includes('skipped') ? 'skipped' : 'success' }] }] };
    if (url === 'labels') return labels.map((name) => ({ name }));
    if (url === 'issues') return [{ number: 1, pull_request: {} }, { number: 2 }, { number: 3, pull_request: {} }];
    return url === 'pulls/1' ? { merged_at: 'x', merge_commit_sha: 'cd' } : { merged_at: null, merge_commit_sha: 'ab' };
  };
  test('切り替えまで進んだ実行だけを数え、ラベルと取り消しから障害対応を見分ける', () =>
    expect(collectDeployments(git, config, new Date(0), api(['hotfix'])).map((d) => [d.commit, d.failed, d.rework]))
      .toEqual([['a', false, undefined], ['b', true, false], ['c', false, true], ['d', false, true]]));
  test('ラベルを付け始める前のデプロイは、不明とする', () =>
    expect(collectDeployments(git, { ...config, reworkSince: '2026-12-08' }, new Date(0), api(['hotfix'])).map((d) => d.rework))
      .toEqual([undefined, undefined, true, true]));
  test('ラベルがなければ、障害対応は 0 件ではなく不明とする', () =>
    expect(collectDeployments(git, config, new Date(0), api([])).every((d) => d.rework === undefined)).toBe(true));
});

const record = (at: string, duplicated: number, over: Partial<TrendRecord> = {}): TrendRecord => ({
  version: 1, at, commit: 'a', structure: { frontend: { lines: 1000, duplicated, mass: 100, complexMass: 10, functions: 9, complexFunctions: 1, hotspots: [] } }, ...over,
});

describe('推移の見せ方', () => {
  const direction = (...records: TrendRecord[]) => analyze(records)[0]!.series[0]!.direction;
  test('28 日以上前の記録と比べ、わずかな差は横ばいとする', () => {
    const old = [record('2026-11-01T00:00:00Z', 90), record('2026-11-20T00:00:00Z', 30), record('2026-12-20T00:00:00Z', 10)];
    expect(direction(...old, record('2026-12-26T00:00:00Z', 50))).toBe('worse');
    expect(direction(...old, record('2026-12-26T00:00:00Z', 34))).toBe('same');
    expect(direction(...old, record('2026-12-26T00:00:00Z', 20))).toBe('better');
    expect(direction(old[0]!)).toBe('unknown');
  });
  test('悪化した指標だけに、影響と次にすることを出す', () => {
    const worse = [record('2026-12-01T00:00:00Z', 10), record('2026-12-26T00:00:00Z', 50)];
    const html = toTrendHtml(worse, about);
    expect(html).toContain('悪化 1 件、横ばい 1 件です。');
    expect(html.match(/次にすること/g)).toHaveLength(1);
    expect(html).toContain('12月1日は 1.0%');
    expect(html).not.toContain('テストの結果は、いつも同じになるか');
    expect(trendMarkdown(worse)).toContain('| コード重複率 | frontend | 5.0% | 1.0% | 悪化 | 1,000 行のうち 50 行が重複 |');
  });
  test('記録が 1 回だけでも、比べたようには見せない', () => {
    const html = toTrendHtml([record('2026-12-26T00:00:00Z', 10)], about);
    expect(html).toContain('比べられる記録は、まだありません。');
    expect(html).not.toContain('class="chart"');
  });
  test('判定のレポートに添えても、総合判定は変わらない', () => {
    const result = { verdict: 'pass' as const, base: 'a', head: 'b', configSource: 'base' as const, warnings: [], gates: [] };
    const html = toHtml(result, about, { history: [record('2026-12-01T00:00:00Z', 10), record('2026-12-26T00:00:00Z', 50)] });
    expect(html).toContain('<p class="word">合格</p>');
    expect(html).toContain('合否には数えていません。');
  });
  test('テスト名に HTML があっても、そのまま埋め込まない', () => {
    const tests = { total: 2, unstable: 1, runs: 3, names: ['<script>x</script>'] };
    expect(toTrendHtml([record('2026-12-26T00:00:00Z', 1, { tests })], about)).not.toContain('<script>x');
  });
});

describe('記録', () => {
  let repo: string;
  const write = (f: string, text: string) => {
    mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    writeFileSync(path.join(repo, f), text);
  };
  const config = (trends: string) => write('quality-meter.yml', `version: 1
projects:
  app: { root: app, coverage: { format: vitest-json, path: c.json }, tests: ["**/*.spec.ts"] }
trends: ${trends}
gates: { branchCoverage: { min: 80 } }
`);
  beforeEach(() => {
    repo = mkdtempSync(path.join(tmpdir(), 'qm-'));
    write('app/a.ts', "import x from 'x';\n\nexport const f = 1;\nexport const g = 2;\n");
    write('app/a.spec.ts', 'const t = 1;\n');
    execFileSync('git', ['init', '-q'], { cwd: repo });
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'x'], { cwd: repo });
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  test('重複は、テストと import を除いた行で数える', () => {
    config('{ duplication: { format: jscpd-json, path: d.json } }');
    write('d.json', JSON.stringify({ duplicates: [{ firstFile: { name: 'app/a.ts', start: 1, end: 3 }, secondFile: { name: 'app/a.spec.ts', start: 1, end: 1 } }] }));
    const { record: found, problems } = measureTrends(repo, new Date());
    expect(problems).toEqual([]);
    expect(found.structure!.app).toMatchObject({ lines: 2, duplicated: 1 });
  });
  test('繰り返しの結果から、変わったテストを見つける', () => {
    config('{ repeatedTests: [{ format: junit-xml, path: "r/*/t.xml" }] }');
    const suite = (body: string) => `<testsuite><testcase classname="A" name="a"/><testcase classname="A" name="b">${body}</testcase></testsuite>`;
    write('r/1/t.xml', suite(''));
    expect(measureTrends(repo, new Date()).problems[0]).toContain('2 回以上');
    write('r/2/t.xml', suite('<failure/>'));
    expect(measureTrends(repo, new Date()).record.tests).toEqual({ total: 2, unstable: 1, runs: 2, names: ['A.b'] });
  });
  test('レポートがなければ、0 とせずに理由を返す', () => {
    config('{ duplication: { format: jscpd-json, path: d.json }, deployments: { workflow: d.yml, step: s, reworkLabel: h, path: e.json } }');
    const { record: found, problems } = measureTrends(repo, new Date());
    expect(problems).toHaveLength(2);
    expect(found.structure!.app).not.toHaveProperty('duplicated');
    expect(found).not.toHaveProperty('deployments');
  });
  test('記録は日時の順に並べ、同じ日時は置き換える', () => {
    const file = path.join(repo, 'h.jsonl');
    for (const r of [record('2026-12-26T00:00:00Z', 1), record('2026-12-01T00:00:00Z', 2), record('2026-12-26T00:00:00Z', 3)]) addToHistory(file, r);
    expect(readHistory(file).map((r) => r.structure!.frontend!.duplicated)).toEqual([2, 3]);
    writeFileSync(file, `${readFileSync(file, 'utf8')}{"version":1`);
    expect(() => readHistory(file)).toThrow('3 行目');
  });
  test('設定の書き間違いを見逃さない', () => {
    config('{ duplicate: {} }');
    expect(() => parseConfig(readFileSync(path.join(repo, 'quality-meter.yml'), 'utf8'))).toThrow('duplicate');
  });
});
