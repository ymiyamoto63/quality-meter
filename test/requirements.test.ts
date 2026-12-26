import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { check } from '../src/check.js';
import { parsePlaywright } from '../src/collectors/playwright.js';
import { parseSpecification } from '../src/collectors/specification.js';
import { collectEvidence, writeManifest } from '../src/evidence.js';
import { toHtml } from '../src/reportHtml.js';
import { checkRequirements, inspectRequirements } from '../src/requirements.js';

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

interface Case { attachments?: object[]; annotations?: object[]; tag?: string; status?: string; expectedStatus?: string; result?: string; line?: number }
const report = (cases: Case[], more = {}) =>
  JSON.stringify({
    config: { rootDir: '/ci/app/e2e' }, errors: [],
    suites: [{ title: 'a.spec.ts', specs: cases.map(({ tag = 'AC-ORDER-001', status = 'expected', expectedStatus = 'passed', result = 'passed', line = 1, attachments, annotations }) => ({
      title: 't', ok: true, tags: [tag], file: 'a.spec.ts', line, tests: [{ status, expectedStatus, annotations, results: [{ status: result, startTime: '2026-12-26T05:00:00Z', attachments }] }],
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

  describe('証跡', () => {
    const image = { name: 'screenshot', contentType: 'image/png', body: Buffer.from('png').toString('base64') };
    const video = () => {
      write('out/v.webm', 'webm');
      return { name: 'video', contentType: 'video/webm', path: path.join(repo, 'out/v.webm') };
    };
    const configure = (requirements: string) => {
      const file = path.join(repo, 'quality-meter.yml');
      write('quality-meter.yml', readFileSync(file, 'utf8').replace(/^requirements: .*$/m, `requirements: ${requirements}`));
      git('commit', '-qam', 'config');
      git('branch', '-f', 'main');
    };
    const inspect = () => inspectRequirements(repo, 'main', '2026-12-26');
    const WITH = '{ specs: ["docs/specs/*.md"], reports: [out/pw.json], evidence: [screenshot, video] }';

    test('求めた証跡がそろわない必須の基準は、確認済みと数えない', () => {
      configure(WITH);
      write('out/pw.json', report([{ attachments: [image] }]));
      expect(rate()).toMatchObject({ status: 'fail', covered: 0, findings: [{ rule: 'evidenceMissing', message: expect.stringContaining('証跡がありません(動画)') }] });
      write('out/pw.json', report([{ attachments: [image, video()] }]));
      expect(rate()).toMatchObject({ status: 'pass', covered: 1 });
    });
    test('記録だけがあってファイルのない証跡は数えない', () => {
      configure(WITH);
      write('out/pw.json', report([{ attachments: [image, { ...video(), path: '/none/v.webm' }] }]));
      expect(rate()).toMatchObject({ status: 'fail', findings: [{ rule: 'evidenceMissing' }] });
    });
    test('証跡を求めない設定では、なくてもよい', () => expect(rate().status).toBe('pass'));

    test('要件をテストの注釈から読む', () => {
      configure('{ annotation: requirement, reports: [out/pw.json] }');
      write('out/pw.json', report([
        { annotations: [{ type: 'requirement', description: 'R1-1-1' }, { type: 'issue', description: 'x' }] },
        { annotations: [{ type: 'requirement', description: 'R1-1-1 注文できる' }] },
        { annotations: [{ type: 'requirement', description: 'R1-1-2 取り消せる' }], status: 'unexpected', result: 'failed' },
      ]));
      const { result, confirmations } = inspect();
      expect(result.gates.map((g) => g.status)).toEqual(['not_applicable', 'fail']);
      expect(confirmations.map((c) => [c.criterion.id, c.criterion.text, c.confirmed, c.tests.length])).toEqual([
        ['R1-1-1', '注文できる', true, 2], ['R1-1-2', '取り消せる', false, 1],
      ]);
    });
    test('番号だけの注釈の文章を、別のファイルで補う', () => {
      configure('{ annotation: requirement, texts: out/texts.json, reports: [out/pw.json] }');
      write('out/pw.json', report([{ annotations: [{ type: 'requirement', description: 'R1-1-1' }] }]));
      expect(rate()).toMatchObject({ status: 'not_measured', reason: expect.stringContaining('texts.json') });
      write('out/texts.json', '{ "R1-1-1": "注文できる" }');
      expect(inspect().confirmations[0]!.criterion.text).toBe('注文できる');
    });
    test('注釈の付いたテストが 1 つもなければ、測定不能', () => {
      configure('{ annotation: requirement, reports: [out/pw.json] }');
      expect(rate()).toMatchObject({ status: 'not_measured', reason: expect.stringContaining('requirement') });
    });
    test.each([
      ['{ reports: [out/pw.json] }', 'どちらか 1 つ'],
      ['{ specs: [a.md], annotation: x, reports: [out/pw.json] }', 'どちらか 1 つ'],
      ['{ specs: [a.md], texts: a.json, reports: [out/pw.json] }', 'annotation とともに'],
      ['{ specs: [a.md], reports: [out/pw.json], evidence: [sound] }', 'sound'],
    ])('設定の誤りを止める: %s', (requirements, message) => {
      configure(requirements);
      expect(inspect).toThrow(message);
    });

    test('要件ごとのフォルダーに写し、内容の SHA-256 を目録に書く', () => {
      write('out/pw.json', report([{ attachments: [image, video(), { name: 'x', contentType: 'image/svg+xml', body: 'eA==' }] }]));
      const { result, confirmations } = inspect();
      const directory = path.join(repo, 'out/evidence');
      const evidence = collectEvidence(confirmations, directory);
      writeManifest(directory, { app: 'a', title: 't', createdAt: new Date(0) }, result, true, evidence);
      const manifest = JSON.parse(readFileSync(path.join(directory, 'evidence.json'), 'utf8'));
      expect(manifest).toMatchObject({ commit: result.head, uncommittedChanges: false, verdict: 'pass' });
      const [file, movie, ...more] = manifest.requirements[0].tests[0].files;
      expect(file).toMatchObject({ kind: 'screenshot', path: 'AC-ORDER-001/1-screenshot.png', bytes: 3 });
      expect(file.sha256).toBe(createHash('sha256').update(readFileSync(path.join(directory, file.path))).digest('hex'));
      expect(movie.path).toBe('AC-ORDER-001/2-video.webm');
      expect(more).toEqual([]);
      expect(() => collectEvidence(confirmations, directory)).toThrow('空のフォルダー');

      const html = toHtml(result, { app: 'a', title: 't', createdAt: new Date(0) }, { evidence, sourceOf: (f) => f.path });
      expect(html).toContain('要件ごとの証跡');
      expect(html).toContain('<img src="AC-ORDER-001/1-screenshot.png"');
      expect(html).toContain('<video src="AC-ORDER-001/2-video.webm"');
    });
    test('番号に含まれる記号で、フォルダーの外へ書かせない', () => {
      configure('{ annotation: requirement, reports: [out/pw.json] }');
      write('out/pw.json', report([{ annotations: [{ type: 'requirement', description: '../../x y' }], attachments: [image] }]));
      const [entry] = collectEvidence(inspect().confirmations, path.join(repo, 'out/evidence'));
      expect(entry!.tests[0]!.files[0]!.path).toBe('______x/1-screenshot.png');
    });
  });
});
