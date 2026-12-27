import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { BASELINE_FILE, formatBaseline } from '../src/baseline.js';
import { check, collectBaseline } from '../src/check.js';
import { EXCEPTIONS_FILE, parseExceptions } from '../src/exceptions.js';
import { toMarkdown } from '../src/report.js';

const T = 'src/test/java/app/ATest.java';
const APPROVED = ', approvedBy: owner, approved: 2026-12-01';
const exception = (more = APPROVED) =>
  `version: 1\nexceptions:\n  - { gate: testWeakening, project: p, rule: testRemoved, file: ${T}, target: ATest > a, reason: 機能の廃止, expires: 2026-12-31${more} }\n`;

test('書き間違えた例外を、黙って無視しない', () => {
  expect(() => parseExceptions(exception(', targets: x'))).toThrow('targets');
  expect(() => parseExceptions(exception().replace('2026-12-31', '2026-02-30'))).toThrow('expires');
  expect(() => parseExceptions(exception(', approved: 2026-12-01'))).toThrow('両方');
  expect(() => parseExceptions(exception(', approvedBy: owner, approved: yesterday'))).toThrow('approved');
  expect(() => parseExceptions(exception().replace('reason: 機能の廃止, ', ''))).toThrow('reason');
});

describe('判定', () => {
  let repo: string;
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: repo });
  const write = (f: string, text: string) => {
    mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    writeFileSync(path.join(repo, f), text);
  };
  const violation = (cls: string) => `Method &lt;app.${cls}.x()&gt; calls method &lt;app.C.y()&gt; in (${cls}.java:3)`;
  const arch = (...violations: string[]) =>
    write('out/TEST-Arch.xml', `<testsuite><testcase name="r" classname="Arch">${
      violations.length ? `<failure type="java.lang.AssertionError">java.lang.AssertionError: \nArchitecture Violation [Priority: MEDIUM] - Rule 'r' was violated (${violations.length} times):\n${violations.join('\n')}\n\tat x.Y</failure>` : ''
    }</testcase></testsuite>`);
  const gate = (id: string, today = '2026-12-26') => check(repo, 'main', today).gates.find((g) => g.id === id)!;
  const A = 'src/main/java/app/A.java';
  const testClass = (...names: string[]) => `class ATest {\n${names.map((n) => `  @Test void ${n}() { assertThat(${n}Service.run()).isEqualTo("${n}"); }`).join('\n')}\n}\n`;
  const commit = () => { git('add', '.'); git('commit', '-qm', 'c'); };

  beforeEach(() => {
    repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qm-')));
    git('init', '-q', '-b', 'main');
    write('.gitignore', 'out/\n');
    write('quality-meter.yml', `version: 1
projects:
  p:
    root: .
    coverage: { format: jacoco-xml, path: out/j.xml }
    architecture: { format: junit-xml, path: "out/TEST-*.xml", rules: [Arch.r] }
    tests: ["src/test/java/**"]
gates:
  branchCoverage: { min: 0 }
  architecture: { maxNew: 0 }
  testWeakening: { maxUnexplained: 0 }
`);
    write(A, 'package app;\nclass A {\n  void x() { new C().y(); }\n}\n');
    write(T, testClass('a', 'b'));
    arch(violation('A'));
    write(BASELINE_FILE, formatBaseline(collectBaseline(repo)));
    commit();
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));
  const branch = () => git('switch', '-qc', 'work');

  test('既存の違反は、クラスを改名しても新規に数えない', () => {
    branch();
    renameSync(path.join(repo, A), path.join(repo, A.replace('A.java', 'B.java')));
    git('add', '-A');
    arch(violation('B'));
    expect(gate('architecture')).toMatchObject({ status: 'pass', value: 0 });
  });
  test('新しい違反は不合格になり、場所を示す', () => {
    branch();
    write('src/main/java/app/D.java', 'class D {}\n');
    arch(violation('A'), violation('D'));
    expect(gate('architecture')).toMatchObject({ status: 'fail', value: 1, findings: [{ file: 'src/main/java/app/D.java', line: 3 }] });
  });
  test('必須の規則が検査されていなければ不合格', () => {
    branch();
    write(A, 'class A {}\n');
    write('out/TEST-Arch.xml', '<testsuite><testcase name="other" classname="Arch"/></testsuite>');
    expect(gate('architecture')).toMatchObject({ status: 'not_measured', reason: expect.stringContaining('Arch.r') });
  });

  test('変更前に承認された例外だけが効き、期限の翌日に切れる', () => {
    write(EXCEPTIONS_FILE, exception());
    commit();
    branch();
    write(T, testClass('b'));
    expect(gate('testWeakening', '2026-12-31')).toMatchObject({ status: 'pass', value: 0, exempted: [{ target: 'ATest > a' }] });
    expect(gate('testWeakening', '2027-01-01').status).toBe('fail');
    const warnings = () => check(repo, 'main', '2026-12-26').warnings;
    expect(warnings()).toEqual([expect.stringContaining('この変更で使った例外が残っています')]);
    write(EXCEPTIONS_FILE, 'version: 1\nexceptions: []\n');
    expect(gate('testWeakening')).toMatchObject({ status: 'pass', exempted: [{ target: 'ATest > a' }] });
    expect(warnings().join()).not.toContain('残っています');
  });
  test('承認の記録がない例外は効かず、そのことを知らせる', () => {
    write(EXCEPTIONS_FILE, exception(''));
    commit();
    branch();
    write(T, testClass('b'));
    const result = check(repo, 'main', '2026-12-26');
    expect(result.gates.find((g) => g.id === 'testWeakening')!.status).toBe('fail');
    expect(result.warnings).toEqual([expect.stringContaining('承認の記録がない例外')]);
  });
  test('不合格の指摘から、例外の書き出しを作る', () => {
    branch();
    write(T, testClass('b'));
    const markdown = toMarkdown(check(repo, 'main', '2026-12-26'));
    const [entry] = parse(/```yaml\n([\s\S]*?)\n```/.exec(markdown)![1]!) as object[];
    write(EXCEPTIONS_FILE, stringify({ version: 1, exceptions: [{ ...entry, reason: '廃止', expires: '2026-12-31', approvedBy: 'owner', approved: '2026-12-01' }] }));
    git('stash', '-qu');
    git('switch', '-q', 'main');
    git('checkout', '-q', 'stash@{0}^3', '--', EXCEPTIONS_FILE);
    commit();
    git('switch', '-qC', 'work');
    write(T, testClass('b'));
    expect(gate('testWeakening')).toMatchObject({ status: 'pass', exempted: [{ message: expect.stringContaining('owner が 2026-12-01 に承認') }] });
    expect(toMarkdown(check(repo, 'main', '2026-12-26'))).not.toContain('```yaml');
  });
  test('例外は、書かれた対象のほかには効かない', () => {
    write(EXCEPTIONS_FILE, exception());
    commit();
    branch();
    write(T, 'class ATest {}\n');
    expect(gate('testWeakening')).toMatchObject({ status: 'fail', value: 1, findings: [{ target: 'ATest > b' }] });
  });
  test('同じ変更で新しく置いた例外と記録は効かない', () => {
    git('rm', '-q', BASELINE_FILE);
    git('commit', '-qm', 'c');
    branch();
    write(T, testClass('b'));
    write(EXCEPTIONS_FILE, exception());
    arch(violation('A'));
    write(BASELINE_FILE, formatBaseline(collectBaseline(repo)));
    const { warnings } = check(repo, 'main', '2026-12-26');
    expect(gate('testWeakening').status).toBe('fail');
    expect(gate('architecture').status).toBe('fail');
    expect(warnings.filter((w) => w.includes('先に単独で'))).toHaveLength(2);
  });
  test('テストファイルごと消しても検知する', () => {
    branch();
    rmSync(path.join(repo, T));
    expect(gate('testWeakening')).toMatchObject({ status: 'fail', value: 2 });
  });
  test.each(['// v8 ignore next', '@lombok.Generated', '// Stryker disable all', '@SuppressFBWarnings("X")'])('測定から外す指定の追加を検知する: %s', (text) => {
    branch();
    write(A, `package app;\nclass A {\n  ${text}\n  void x() { new C().y(); }\n}\n`);
    expect(gate('testWeakening')).toMatchObject({ status: 'fail', findings: [{ rule: 'measurementExcluded', line: 3 }] });
  });
});
