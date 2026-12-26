import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { check } from '../src/check.js';
import { parsePlaywright } from '../src/collectors/playwright.js';
import { parseSpecification } from '../src/collectors/specification.js';
import { checkRequirements } from '../src/requirements.js';

const spec = (...items: string[]) => `---\nfeature: ORDER\n---\n# 注文\n\n## 受け入れ基準\n\n${items.map((i) => `- ${i}`).join('\n')}\n`;
const [A1, A2, A3] = ['[AC-ORDER-001][必須] 注文できる', '[AC-ORDER-002][任意] 履歴を出せる', '[AC-ORDER-003][廃止] FAX で送れる'];

describe('parseSpecification', () => {
  const problems = (text: string) => parseSpecification('s.md', text).problems.map((p) => p.target);

  test('番号、区分、文言、行を読む', () => {
    const { criteria, problems: none } = parseSpecification('s.md', spec(A1, `${A2}\n  CSV とする`, A3));
    expect(none).toEqual([]);
    expect(criteria.map((c) => [c.id, c.level, c.text, c.line])).toEqual([
      ['AC-ORDER-001', '必須', '注文できる', 8],
      ['AC-ORDER-002', '任意', '履歴を出せる CSV とする', 9],
      ['AC-ORDER-003', '廃止', 'FAX で送れる', 11],
    ]);
  });
  test.each([
    ['番号がない', spec('注文できる'), '注文できる'],
    ['桁が違う', spec('[AC-ORDER-1][必須] x'), '[AC-ORDER-1][必須] x'],
    ['区分がない', spec('[AC-ORDER-001] x'), '[AC-ORDER-001] x'],
    ['知らない区分', spec('[AC-ORDER-001][推奨] x'), '[AC-ORDER-001][推奨] x'],
    ['全角の括弧', spec('［AC-ORDER-001］［必須］ x'), '［AC-ORDER-001］［必須］ x'],
    ['字下げ', spec(`${A1}\n  - [AC-ORDER-002][必須] x`), '- [AC-ORDER-002][必須] x'],
    ['機能コードの食い違い', spec('[AC-STOCK-001][必須] x'), 'AC-STOCK-001'],
    ['見出しの外', `${spec(A1)}\n## 補足\n- [AC-ORDER-002][必須] x\n`, 'AC-ORDER-002'],
    ['機能コードの宣言がない', `## 受け入れ基準\n- ${A1}\n`, 'feature'],
    ['基準がない', '---\nfeature: ORDER\n---\n# 注文\n', '受け入れ基準'],
  ])('読み飛ばさずに問題とする: %s', (_, text, target) => expect(problems(text)).toEqual([target]));
  test('ほかの見出しの箇条書きと、コードの例は対象にしない', () =>
    expect(problems(`${spec(A1)}\n## 補足\n- メモ\n\n\`\`\`\n- [AC-X-1] 例\n\`\`\`\n`)).toEqual([]));
});

interface Case { tag?: string; status?: string; expectedStatus?: string; result?: string; line?: number }
const report = (cases: Case[], more = {}) =>
  JSON.stringify({
    config: { rootDir: '/ci/app/e2e' }, errors: [],
    suites: [{ title: 'a.spec.ts', specs: cases.map(({ tag = 'AC-ORDER-001', status = 'expected', expectedStatus = 'passed', result = 'passed', line = 1 }) => ({
      title: 't', ok: true, tags: [tag], file: 'a.spec.ts', line, tests: [{ status, expectedStatus, results: [{ status: result }] }],
    })) }],
    ...more,
  });

describe('parsePlaywright', () => {
  test.each([
    [{}, 'passed'],
    [{ status: 'skipped', expectedStatus: 'skipped', result: 'skipped' }, 'skipped'],
    [{ expectedStatus: 'failed', result: 'failed' }, 'expected-failure'],
    [{ status: 'flaky' }, 'flaky'],
    [{ status: 'unexpected', result: 'timedOut' }, 'failed'],
  ])('ok に頼らずに結果を決める: %o', (c, outcome) => expect(parsePlaywright(report([c])).tests[0]!.outcome).toBe(outcome));
  test('読み込めないテストファイルがあれば、残りだけで判定しない', () =>
    expect(() => parsePlaywright(report([{}], { errors: [{ message: 'SyntaxError\n at' }] }))).toThrow('SyntaxError'));
});

describe('判定', () => {
  let repo: string;
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: repo });
  const write = (f: string, text: string) => {
    mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    writeFileSync(path.join(repo, f), text);
  };
  const S = 'docs/specs/order.md';
  const T = 'app/e2e/a.spec.ts';
  const e2e = (body = 'expect(page).toHaveTitle("x");') => `test('t', { tag: '@AC-ORDER-001' }, async ({ page }) => { ${body} });\n`;
  const rate = () => checkRequirements(repo, 'main', '2026-12-26').gates.find((g) => g.id === 'requirements')!;
  const consistency = () => check(repo, 'main', '2026-12-26').gates.find((g) => g.id === 'specification')!;

  beforeEach(() => {
    repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qm-')));
    git('init', '-q', '-b', 'main');
    write('.gitignore', 'out/\n');
    write('quality-meter.yml', `version: 1
projects:
  app: { root: app, coverage: { format: vitest-json, path: c.json }, tests: ["e2e/**"] }
requirements: { specs: ["docs/specs/*.md"], reports: [out/pw.json] }
gates:
  branchCoverage: { min: 0 }
  requirements: { min: 100 }
`);
    write(S, spec(A1, A2, A3));
    write(T, e2e());
    git('add', '.');
    git('commit', '-qm', 'base');
    git('switch', '-qc', 'work');
    write('out/pw.json', report([{}]));
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  test('必須の基準がすべて確認できれば合格し、任意は知らせるだけにする', () => {
    const gate = rate();
    expect(gate).toMatchObject({ status: 'pass', value: 100, covered: 1, total: 1 });
    expect(gate.notices).toMatchObject([{ target: 'AC-ORDER-002' }]);
  });
  test('コンテナの中のパスでも、テストの場所を示す', () => {
    write('out/pw.json', report([{ status: 'unexpected', result: 'failed' }]));
    expect(rate().findings).toMatchObject([{ rule: 'testFailed', target: 'AC-ORDER-001', message: expect.stringContaining(`${T}:1`) }]);
  });
  test('1 件でも合格しないテストがあれば、満たしたとみなさない', () => {
    write('out/pw.json', report([{}, { status: 'skipped', result: 'skipped' }]));
    expect(rate()).toMatchObject({ status: 'fail', value: 0, findings: [{ rule: 'testSkipped' }] });
  });
  test('テストのない必須の基準は不合格', () => {
    write(S, spec(A1, '[AC-ORDER-004][必須] 取り消せる'));
    expect(rate()).toMatchObject({ status: 'fail', value: 50, findings: [{ rule: 'untested', target: 'AC-ORDER-004' }] });
  });
  test('仕様書にない番号は、充足率が 100% でも不合格', () => {
    write('out/pw.json', report([{}, { tag: 'AC-ORDER-099' }]));
    expect(rate()).toMatchObject({ status: 'fail', value: 100, findings: [{ rule: 'unknownCriterion' }] });
  });
  test('検証のないテストを知らせる', () => {
    write(T, e2e('await page.goto("/");'));
    write('out/pw.json', report([{}]));
    expect(rate().notices!.map((n) => n.message)).toContain('テストの本文に検証が見当たりません: t');
  });
  test('ソースより古いレポートと、空のレポートは使わない', () => {
    write('out/pw.json', report([]));
    expect(rate()).toMatchObject({ status: 'not_measured', reason: expect.stringContaining('1つもありません') });
    execFileSync('touch', ['-d', '2020-01-01', path.join(repo, 'out/pw.json')]);
    expect(rate()).toMatchObject({ status: 'not_measured', reason: expect.stringContaining('古い') });
  });

  test('仕様書に触れない変更では、整合を判定しない', () => expect(consistency().status).toBe('not_applicable'));
  test.each([
    ['行の削除', spec(A2, A3), 'criterionRemoved'],
    ['廃止した番号の再利用', spec(A1, A2, '[AC-ORDER-003][必須] メールで送れる'), 'criterionReused'],
    ['番号の重複', spec(A1, A2, A3, A1), 'specInvalid'],
  ])('不合格にする: %s', (_, text, rule) => {
    write(S, text);
    expect(consistency()).toMatchObject({ status: 'fail', findings: [{ rule }] });
  });
  test('仕様書ごと消しても検知する', () => {
    rmSync(path.join(repo, S));
    expect(consistency()).toMatchObject({ status: 'fail', value: 3 });
  });
  test('区分と文言の変更、テストのない新しい基準を知らせる', () => {
    write(S, spec('[AC-ORDER-001][必須] 5個まで注文できる', '[AC-ORDER-002][廃止] 履歴を出せる', A3, '[AC-ORDER-004][必須] 取り消せる'));
    const gate = consistency();
    expect(gate.status).toBe('pass');
    expect(gate.notices!.map((n) => n.message)).toEqual([
      '文言が変わりました。対応するテストは変わっていません: AC-ORDER-001',
      '区分が「任意」から「廃止」に変わりました: AC-ORDER-002',
      '新しい受け入れ基準に対応する E2E テストがまだありません: AC-ORDER-004',
    ]);
  });
  test('対応するテストも変えていれば、文言の変更だけを知らせる', () => {
    write(S, spec('[AC-ORDER-001][必須] 5個まで注文できる', A2, A3));
    write(T, e2e('expect(page).toHaveTitle("y");'));
    expect(consistency().notices!.map((n) => n.message)).toEqual(['文言が変わりました: AC-ORDER-001']);
  });
});
