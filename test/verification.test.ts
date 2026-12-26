import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { parseProofs } from '../src/collectors/proofs.js';
import { parseLogic } from '../src/verification/logic.js';
import { verify } from '../src/verification/measure.js';
import { toVerificationHtml, verificationMarkdown } from '../src/verification/report.js';

const jbmc = (method: string, status: 'SUCCESS' | 'FAILURE', extra: object[] = []) => JSON.stringify([
  { program: 'JBMC 5.95.1 (cbmc-5.95.1)' }, ...extra,
  { result: [
    { property: `java::com.example.StockProof.${method}:(II)V.assertion.1`, status, description: 'assertion' },
    { property: 'java::com.example.Stock.left:()I.null-pointer-exception.1', status: 'SUCCESS', description: 'Null pointer check' },
  ] },
  { cProverStatus: status === 'SUCCESS' ? 'success' : 'failure' },
]);
const alloy = (found: Record<string, boolean>) => JSON.stringify({ commands: Object.fromEntries(Object.entries(found).map(([name, instance]) =>
  [name, { type: name.startsWith('show') ? 'run' : 'check', source: `check ${name} for 3 but 2 Company, 1..6 steps`, ...(instance && { solution: [{ instances: [{}] }] }) }])) });
const junit = (failed: boolean) => `<testsuite><testcase name="neverGoesDown" classname="com.example.ClockPropertyTest">${failed ? '<failure/>' : ''}</testcase></testsuite>`;

describe('検証の結果の読み取り', () => {
  test('JBMC は、すべての検査が成功したときだけ成立とする', () => {
    expect(parseProofs['jbmc-json'](jbmc('never', 'SUCCESS'))).toEqual([{ name: 'StockProof.never', holds: true }]);
    expect(parseProofs['jbmc-json'](jbmc('never', 'FAILURE'))[0]!.holds).toBe(false);
  });

  test('繰り返しを打ち切った JBMC の成功は、証明と認めない', () =>
    expect(() => parseProofs['jbmc-json'](jbmc('never', 'SUCCESS', [{ messageText: '**** WARNING: Use --unwinding-assertions to obtain sound verification results' }])))
      .toThrow('証明とはいえません'));

  test('途中で終わった JBMC と、assert のない検証は読まない', () => {
    expect(() => parseProofs['jbmc-json']('[{"program":"JBMC"}]')).toThrow('最後まで');
    expect(() => parseProofs['jbmc-json']('[{"result":[]},{"cProverStatus":"success"}]')).toThrow('assert');
  });

  test('Alloy は、反例のない check を範囲付きで成立とし、例が 1 つもなければ前提を疑う', () => {
    expect(parseProofs['alloy-receipt'](alloy({ moves: false, stays: true, showOne: false }))).toEqual([
      { name: 'moves', holds: true, satisfiable: true, scope: '3 but 2 Company, 1..6 steps' },
      { name: 'stays', holds: false, satisfiable: true, scope: '3 but 2 Company, 1..6 steps' },
    ]);
    expect(parseProofs['alloy-receipt'](alloy({ moves: false }))[0]!.satisfiable).toBe(false);
  });
});

describe('重要ロジックのファイル', () => {
  const logic = (more: string) => `version: 1\nlogic:\n  - { id: a, name: A, risk: R, code: [a.java], ${more} }`;
  test.each([
    ['properties: []', 'properties が空です'],
    ['properties: [{ text: T, by: proof, name: n }]', 'by は'],
    ['properties: [{ text: T, name: n }]', 'by がありません'],
    ['properties: [{ text: T, by: code-proof }]', 'name を文字列'],
    ['properties: [{ text: T, by: property-test, name: n, reached: m }]', 'code-proof だけ'],
    ['approved: yes, properties: [{ text: T }]', 'approved は'],
  ])('%s を拒む', (more, message) => expect(() => parseLogic(logic(more), 'l.yml')).toThrow(message));
});

describe('網羅性', () => {
  let root: string;
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'qm-'));
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: root });
    put('quality-meter.yml', `version: 1
projects: { app: { root: ., coverage: { format: jacoco-xml, path: j.xml } } }
verification:
  logic: logic.yml
  reports: [{ format: jbmc-json, path: "v/*.json" }, { format: alloy-receipt, path: a.json }, { format: junit-xml, path: t.xml }]
gates: { branchCoverage: { min: 80 } }`);
    put('logic.yml', `version: 1
logic:
  - id: stock
    name: 在庫
    risk: 売りすぎる
    approved: 2026-12-26
    code: [Stock.java]
    properties: [{ text: 在庫を超えない, by: code-proof, name: com.example.StockProof.never, reached: com.example.StockProof.reached, assumes: [1 人ずつ注文する] }]
  - id: clock
    name: 時計
    risk: 期限を誤る
    approved: 2026-12-26
    code: [Clock.java]
    properties: [{ text: 減らない, by: property-test, name: com.example.ClockPropertyTest.neverGoesDown }, { text: 承認は進む, by: design-model, name: moves }]
  - id: mail
    name: 通知
    risk: 届かない
    approved: 2026-12-26
    code: [Mail.java]
    properties: [{ text: 必ず届く }]
  - id: later
    name: <候補>
    risk: 不明
    code: [Later.java]
    properties: [{ text: 成り立つ, by: design-model, name: stays }]`);
    for (const f of ['Stock', 'Clock', 'Mail', 'Later']) put(`${f}.java`, '');
    put('v/never.json', jbmc('never', 'SUCCESS'));
    put('v/reached.json', jbmc('reached', 'FAILURE'));
    put('a.json', alloy({ moves: false, stays: true }));
    put('t.xml', junit(false));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test('証明、設計の検証、試験を分けて数え、候補は数にも合否にも含めない', () => {
    const v = verify(root);
    expect(v.verdict).toBe('pass');
    expect(v.problems).toEqual([]);
    expect(v.logic.map((l) => l.status)).toEqual(['verified', 'tested', 'none']);
    expect(v.candidates.map((l) => l.status)).toEqual(['broken']);
    expect(v.coverage).toEqual({
      logic: 3, verified: 1, tested: 1, properties: 4, assumptions: 1,
      held: { 'code-proof': 1, 'design-model': 1, 'property-test': 1 },
    });
  });

  test.each<[string, () => void, string]>([
    ['反例がある', () => put('v/never.json', jbmc('never', 'FAILURE')), ''],
    ['結果がない', () => rmSync(path.join(root, 'v/never.json')), 'never がありません'],
    ['前提を満たす入力がない', () => put('v/reached.json', jbmc('reached', 'SUCCESS')), '前提を満たす入力がありません'],
    ['前提を確かめていない', () => rmSync(path.join(root, 'v/reached.json')), 'reached がありません'],
  ])('%sと、不合格にする', (_, change, problem) => {
    change();
    const v = verify(root);
    expect(v.verdict).toBe('fail');
    expect(v.logic[0]!.properties[0]!.problem ?? '').toContain(problem);
  });

  test('対象のコードがなくなると、不合格にする', () => {
    rmSync(path.join(root, 'Stock.java'));
    expect(verify(root)).toMatchObject({ verdict: 'fail', problems: ['stock のコードが見つかりません: Stock.java'] });
  });

  test('結果を HTML と Markdown に出す', () => {
    const v = verify(root);
    const html = toVerificationHtml(v, { app: 'my-app', title: '検証', createdAt: new Date('2026-12-26T05:30:00Z') });
    expect(html).toContain('重要と指定した処理 3 件のうち、1 件を検証済みです。');
    expect(html).toContain('範囲は、すべての入力');
    expect(html).toContain('仮定: 1 人ずつ注文する');
    expect(html).not.toContain('<候補>');
    expect(verificationMarkdown(v)).toContain('重要と指定した処理 3 件のうち、検証済み 1 件、試験で確認 1 件');
  });
});
