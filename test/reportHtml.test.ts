import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Git } from '../src/git.js';
import { writePdf } from '../src/pdf.js';
import { toHtml } from '../src/reportHtml.js';
import type { CheckResult, GateResult } from '../src/types.js';

const about = { app: 'my-app', title: '注文を直す', createdAt: new Date('2026-12-26T05:30:00Z') };
const coverage: GateResult = {
  id: 'branchCoverage', project: 'frontend', status: 'fail', value: 60, threshold: 80, covered: 6, total: 10,
  reason: '変更行の分岐 10 件のうち 6 件を実行', findings: [{ file: 'src/a.ts', line: 3, message: '未実行の分岐が 4 件あります' }],
};
const gate = (over: Partial<GateResult>): GateResult => ({ ...coverage, ...over });
const report = (gates: GateResult[], over: Partial<CheckResult> = {}, options = {}) =>
  toHtml({
    verdict: gates.some((g) => g.status === 'fail' || g.status === 'not_measured') ? 'fail' : 'pass',
    base: 'a'.repeat(40), head: 'b'.repeat(40), configSource: 'base', warnings: [], gates, ...over,
  }, about, options);

describe('承認者向けのレポート', () => {
  test('不合格なら、総合判定、理由、次にすることを平易な言葉で示す', () => {
    const html = report([coverage, gate({ project: 'backend', status: 'pass', value: 100, covered: 10, findings: [] })]);
    expect(html).toContain('<p class="word">不合格</p>');
    expect(html).toContain('基準に届かない検査が 1 件あります。承認の前に対応が必要です。');
    expect(html).toContain('承認の前に必要なこと');
    expect(html).toContain('画面側');
    expect(html).toContain('60%(基準は 80% 以上)');
    expect(html).toContain('10 通りの動きのうち 6 通りを確認。基準まであと 2 通り');
    expect(html).toContain('2026年12月26日 14:30');
  });

  test('合格なら、必要な対応を出さない', () => {
    const html = report([gate({ status: 'pass', value: 100, covered: 10, findings: [] })]);
    expect(html).toContain('判定した 1 件の検査が、すべて基準を満たしています。');
    expect(html).not.toContain('承認の前に必要なこと');
  });

  test('対象がなければ、合格の根拠があるようには見せない', () => {
    const { value, covered, total, ...rest } = coverage;
    expect(report([{ ...rest, status: 'not_applicable', findings: [] }])).toContain('今回の変更に、判定の対象はありませんでした。');
  });

  test('測定できなかった検査を、基準に届かない検査と分けて示す', () => {
    const { value, covered, total, ...rest } = coverage;
    const html = report([{ ...rest, status: 'not_measured', reason: 'レポートがありません', findings: [] }]);
    expect(html).toContain('測定できなかった検査が 1 件あります');
    expect(html).toContain('検査を実行し直すよう');
  });

  test('全体の割合が足りていても、重要ロジックが不合格の理由なら、それを示す', () => {
    const html = report([gate({
      id: 'mutationScore', value: 85, threshold: 70, covered: 17, total: 20,
      critical: { value: 50, threshold: 90, covered: 2, total: 4 },
    })]);
    expect(html).toContain('重要な業務ルールで 50%(基準は 90% 以上)');
    expect(html).toContain('うち、重要な業務ルール');
  });

  test('割合が足りているのに不合格なら、ほかの問題の件数を示す', () => {
    expect(report([gate({ id: 'requirements', project: '全体', value: 100, threshold: 100, covered: 4, total: 4 })]))
      .toContain('割合は 100% で基準を満たしていますが、ほかの問題が 1 件あります');
  });

  test('注意、承認済みの例外、確かめてほしい変更を隠さない', () => {
    const html = report(
      [gate({ id: 'testWeakening', status: 'pass', value: 0, threshold: 0, findings: [],
        exempted: [{ file: 'a.spec.ts', message: '例外の内容' }], notices: [{ file: 'b.spec.ts', message: '変更の内容' }] })],
      { warnings: ['設定は作業中の版です'] },
    );
    for (const text of ['設定は作業中の版です', '承認済みの例外', '例外の内容', '人が見て確かめてほしい変更', '変更の内容']) expect(html).toContain(text);
  });

  test('期待値の書き換えは、ほかの変更と分けて、検査ごとの結果より前に示す', () => {
    const notices = [{ file: 'a.spec.ts', rule: 'expectationChanged', message: '期待値の内容' }, { file: 'b.spec.ts', message: 'ほかの内容' }];
    const html = report([gate({ id: 'testWeakening', notices })]);
    expect(html.indexOf('期待値の内容')).toBeGreaterThan(html.indexOf('正しさの基準が変わったテスト'));
    expect(html.indexOf('検査ごとの結果')).toBeGreaterThan(html.indexOf('期待値の内容'));
    expect(html.indexOf('ほかの内容')).toBeGreaterThan(html.indexOf('検査ごとの結果'));
  });

  test('変更行に分岐がなければ、処理の実行だけを示す', () => {
    const steps = { value: 50, threshold: 80, covered: 1, total: 2 };
    const html = report([gate({ value: 50, covered: undefined, total: undefined, steps })]);
    expect(html).toContain('変更した処理 2 か所のうち 1 か所を実行');
    expect(html).not.toContain('通りの動きのうち');
  });

  test('コードや題名に含まれる記号を、HTML として解釈させない', () => {
    const evil = '<img src=x onerror="alert(1)">';
    const html = toHtml({
      verdict: 'fail', base: 'a', head: 'b', configSource: 'base', warnings: [evil],
      gates: [gate({ project: evil, reason: evil, findings: [{ file: evil, message: evil }], notices: [{ file: evil, message: evil }] })],
    }, { ...about, app: evil, title: evil });
    expect(html).not.toContain('<img');
    expect(html).not.toContain('"alert');
  });

  test('外部のファイルを読まない', () => {
    expect(report([coverage])).not.toMatch(/(?:src|href)="(?!#)|url\(|@import/);
  });

  test('件数が多い一覧は、残りの件数を示して省く', () => {
    const findings = Array.from({ length: 25 }, (_, i) => ({ file: `src/f${i}.ts`, message: 'x' }));
    const html = report([gate({ findings })]);
    expect(html).toContain('src/f19.ts');
    expect(html).not.toContain('src/f20.ts');
    expect(html).toContain('ほか 5 件');
  });

  test('PDF 用の形では、折りたたみを開いておく', () => {
    expect(report([coverage])).toContain('<details class="technical">');
    expect(report([coverage], {}, { expanded: true })).toContain('<details class="technical" open>');
  });
});

describe('PDF とリポジトリの名前', () => {
  let work: string;
  beforeEach(() => { work = mkdtempSync(path.join(tmpdir(), 'qm-test-')); });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(work, { recursive: true, force: true });
  });
  const browser = (script: string) => {
    const file = path.join(work, 'browser');
    writeFileSync(file, `#!/bin/sh\n${script}\n`);
    chmodSync(file, 0o755);
    vi.stubEnv('QM_BROWSER', file);
  };

  test('ブラウザーが作った PDF を、指定した場所に置く', () => {
    browser('for a in "$@"; do case "$a" in --print-to-pdf=*) printf pdf > "${a#--print-to-pdf=}";; esac; done');
    writePdf('<p>x</p>', path.join(work, 'out.pdf'));
    expect(readFileSync(path.join(work, 'out.pdf'), 'utf8')).toBe('pdf');
  });

  test('ブラウザーが失敗したら、理由を示して止まる', () => {
    browser('exit 3');
    expect(() => writePdf('', path.join(work, 'out.pdf'))).toThrow('PDF を作れませんでした');
    browser('exit 0');
    expect(() => writePdf('', path.join(work, 'out.pdf'))).toThrow('PDF を作れませんでした');
    expect(existsSync(path.join(work, 'out.pdf'))).toBe(false);
  });

  test('指定したブラウザーがなければ、そう伝える', () => {
    vi.stubEnv('QM_BROWSER', path.join(work, 'none'));
    expect(() => writePdf('', path.join(work, 'out.pdf'))).toThrow('QM_BROWSER');
  });

  test('アプリの名前は、リモートの名前を優先する', () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: work });
    git('init', '-q');
    expect(new Git(work).repositoryName()).toBe(path.basename(work));
    git('remote', 'add', 'origin', 'https://example.com/me/my-app.git');
    expect(new Git(work).repositoryName()).toBe('my-app');
  });
});
