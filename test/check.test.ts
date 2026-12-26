import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { check } from '../src/check.js';

let repo: string;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo });
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), text);
};
const config = (min: number) =>
  `version: 1\nprojects:\n  front:\n    root: front\n    coverage: { format: vitest-json, path: coverage/c.json }\n    tests: ["src/**/*.spec.ts"]\n  back:\n    root: back\n    coverage: { format: jacoco-xml, path: target/jacoco.xml }\n    tests: ["src/test/**"]\ngates:\n  branchCoverage: { min: ${min} }\n`;
const jacoco = (missed: number, covered: number) =>
  write('back/target/jacoco.xml', `<report><package name="app"><sourcefile name="A.java"><line nr="2" mb="${missed}" cb="${covered}"/></sourcefile></package></report>`);
const back = () => check(repo, 'main').gates.find((g) => g.project === 'back')!;
const JAVA = 'back/src/main/java/app/A.java';

beforeEach(() => {
  repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qm-')));
  git('init', '-q', '-b', 'main');
  write('.gitignore', 'target/\ncoverage/\n');
  write('quality-meter.yml', config(80));
  write(JAVA, 'class A {\n  // 元の行\n}\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('switch', '-qc', 'work');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

test('変更行の分岐が足りなければ不合格にし、場所を示す', () => {
  write(JAVA, 'class A {\n  boolean f(int a) { return a > 0 && a < 9; }\n}\n');
  jacoco(2, 2);
  const result = check(repo, 'main');
  expect(result.verdict).toBe('fail');
  expect(back()).toMatchObject({ status: 'fail', value: 50, covered: 2, total: 4 });
  expect(back().findings).toEqual([{ file: JAVA, line: 2, message: '未実行の分岐が 2 件あります' }]);
});

test('変更がなければ、レポートがなくても合格', () => {
  expect(check(repo, 'main').verdict).toBe('pass');
});

test('変更があるのにレポートがなければ不合格', () => {
  write(JAVA, 'class A {\n  int x;\n}\n');
  expect(check(repo, 'main').verdict).toBe('fail');
  expect(back().status).toBe('not_measured');
});

test('ソースより古いレポートは使わない', () => {
  jacoco(0, 4);
  utimesSync(path.join(repo, 'back/target/jacoco.xml'), 1, 1);
  write(JAVA, 'class A {\n  int x;\n}\n');
  expect(back()).toMatchObject({ status: 'not_measured', reason: expect.stringContaining('古い') });
});

test('分岐のある新しいファイルがレポートになければ不合格。型だけの Java は問題にしない', () => {
  write('back/src/main/java/app/B.java', 'interface B {\n  java.util.List<?> f(); // if (x)\n}\n');
  jacoco(0, 4);
  expect(back().status).toBe('not_applicable');
  write('back/src/main/java/app/C.java', 'class C {\n  int f(boolean a) { return a ? 1 : 2; }\n}\n');
  jacoco(0, 4);
  expect(back()).toMatchObject({ status: 'not_measured', findings: [{ file: 'back/src/main/java/app/C.java' }] });
});

test('同じ変更の中で基準を下げても、変更前の基準で判定する', () => {
  write('quality-meter.yml', config(0));
  write(JAVA, 'class A {\n  boolean f(int a) { return a > 0 && a < 9; }\n}\n');
  jacoco(2, 2);
  const result = check(repo, 'main');
  expect(result).toMatchObject({ verdict: 'fail', configSource: 'base' });
  expect(result.warnings[0]).toContain('変更前の設定');
});

test('設定を消しても、変更前の設定で判定する', () => {
  git('rm', '-q', 'quality-meter.yml');
  write(JAVA, 'class A {\n  boolean f(int a) { return a > 0; }\n}\n');
  jacoco(2, 0);
  expect(check(repo, 'main').verdict).toBe('fail');
});

test('フロントエンドは絶対パスのレポートを読み、テスト自体は対象にしない', () => {
  write('front/src/a.ts', 'export const f = (a: boolean) => (a ? 1 : 2);\n');
  write('front/src/a.spec.ts', 'if (true) {}\n');
  const file = path.join(repo, 'front/src/a.ts');
  const at = { start: { line: 1 } };
  write('front/coverage/c.json', JSON.stringify({ [file]: { path: file, branchMap: { 0: { loc: at, locations: [at, at] } }, b: { 0: [1, 1] } } }));
  expect(check(repo, 'main').gates[0]).toMatchObject({ project: 'front', status: 'pass', covered: 2, total: 2 });
});

test('どのプロジェクトにも属さないソースは警告する', () => {
  write('tools/x.ts', 'export {};\n');
  expect(check(repo, 'main').warnings.join()).toContain('tools/x.ts');
});
