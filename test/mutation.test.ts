import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { check, mutationTargets } from '../src/check.js';
import { parsePit, parseStryker } from '../src/collectors/mutation.js';

const stryker = (files: Record<string, [line: number, status: string][]>, mutate = ['src/**/*.ts', '!src/gen/**']) =>
  JSON.stringify({
    config: { mutate },
    files: Object.fromEntries(Object.entries(files).map(([f, m]) => [f, {
      mutants: m.map(([line, status]) => ({ mutatorName: 'M', replacement: 'x', status, location: { start: { line } } })),
    }])),
  });
const pit = (...m: [line: number, status: string][]) =>
  `<?xml version="1.0"?><mutations partial="true">${m.map(([line, status]) => `<mutation detected='true' status='${status}'><sourceFile>A.java</sourceFile><mutatedClass>app.A$Inner</mutatedClass><lineNumber>${line}</lineNumber><mutator>org.x.MathMutator</mutator><description>d</description></mutation>`).join('')}</mutations>`;

test('コンパイルできない変異と、対象から外した変異は分母に含めない', () => {
  const all = ['Killed', 'Timeout', 'Survived', 'NoCoverage', 'CompileError', 'RuntimeError', 'Ignored'];
  const { mutants } = parseStryker(stryker({ './src/a.ts': all.map((s) => [1, s]) }));
  expect(mutants.get('src/a.ts')!.map((m) => m.outcome)).toEqual(['detected', 'detected', 'survived', 'uncovered']);
});
test('PIT の入れ子のクラスも、元のファイルに対応付ける', () => {
  expect(parsePit(pit([3, 'SURVIVED'], [4, 'NON_VIABLE'])).mutants).toEqual(
    new Map([['app/A.java', [{ line: 3, rule: 'Math', change: 'd', outcome: 'survived' }]]]),
  );
  expect(parsePit('<mutations/>').mutants.size).toBe(0);
});
test.each([
  ['途中で終わった StrykerJS', () => parseStryker(stryker({ a: [[1, 'Pending']] }))],
  ['途中で終わった PIT', () => parsePit(pit([1, 'STARTED']))],
  ['行の範囲を絞った StrykerJS', () => parseStryker(stryker({}, ['src/a.ts:1-3']))],
  ['途中で切れた XML', () => parsePit(pit([1, 'KILLED']).slice(0, -20))],
])('使えないレポートを読まない: %s', (_, read) => expect(read).toThrow());

describe('判定', () => {
  let repo: string;
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: repo });
  const write = (f: string, text: string) => {
    mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    writeFileSync(path.join(repo, f), text);
  };
  const gate = (project = 'web') => check(repo, 'main', '2026-12-26').gates.find((g) => g.id === 'mutationScore' && g.project === project)!;
  const JAVA = 'api/src/main/java/app/A.java';

  beforeEach(() => {
    repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qm-')));
    git('init', '-q', '-b', 'main');
    write('.gitignore', 'out/\n');
    write('quality-meter.yml', `version: 1
projects:
  web:
    root: web
    coverage: { format: vitest-json, path: out/c.json }
    mutation: { format: stryker-json, path: out/m.json }
    critical: ["src/price.ts"]
    tests: ["src/**/*.spec.ts"]
  api:
    root: api
    coverage: { format: jacoco-xml, path: out/j.xml }
    mutation: { format: pit-xml, path: "out/*/m.xml", exclude: ["**/*Configuration.java"] }
    critical: ["src/main/java/app/A.java"]
gates:
  branchCoverage: { min: 0 }
  mutationScore: { min: 50, criticalMin: 90 }
`);
    write('web/src/a.ts', 'old();\nkeep();\n');
    write('web/src/price.ts', 'old();\n');
    write(JAVA, 'class A {}\n');
    write('quality-meter-exceptions.yml', 'version: 1\nexceptions:\n  - { gate: mutationScore, project: web, rule: M, file: web/src/a.ts, target: "same(); → x", reason: 意味が変わらない, expires: 2026-12-31, approvedBy: owner, approved: 2026-12-01 }\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    git('switch', '-qc', 'work');
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  test('変更行の変異だけで判定する', () => {
    write('web/src/a.ts', 'changed();\nkeep();\n');
    write('web/out/m.json', stryker({ 'src/a.ts': [[1, 'Killed'], [1, 'NoCoverage'], [2, 'Survived']] }));
    expect(gate()).toMatchObject({ status: 'pass', value: 50, covered: 1, total: 2, findings: [{ line: 1, target: 'changed(); → x' }] });
  });
  test('重要ロジックの低さは、ほかの箇所の高さで隠れない', () => {
    write('web/src/a.ts', 'changed();\nkeep();\n');
    write('web/src/price.ts', 'changed();\n');
    write('web/out/m.json', stryker({ 'src/a.ts': Array(9).fill([1, 'Killed']), 'src/price.ts': [[1, 'Killed'], [1, 'Survived']] }));
    expect(gate()).toMatchObject({ status: 'fail', value: 90.9 });
  });
  test('承認済みの例外は、分母から外す', () => {
    write('web/src/a.ts', 'same();\nkeep();\n');
    write('web/out/m.json', stryker({ 'src/a.ts': [[1, 'Survived'], [1, 'Killed']] }));
    expect(gate()).toMatchObject({ status: 'pass', value: 100, total: 1, exempted: [{ rule: 'M' }] });
  });
  test('対象に入っていて候補がないファイルと、対象の外のファイルを区別する', () => {
    write('web/src/types.ts', 'export type A = 1;\n');
    write('web/out/m.json', stryker({}));
    expect(gate().status).toBe('not_applicable');
    write('web/src/gen/b.ts', 'b();\n');
    write('web/out/m.json', stryker({}));
    expect(gate()).toMatchObject({ status: 'not_measured', findings: [{ file: 'web/src/gen/b.ts' }] });
  });
  test('テストを変えた後に実行していなければ、古いレポートとみなす', () => {
    write('web/src/a.ts', 'changed();\nkeep();\n');
    write('web/out/m.json', stryker({ 'src/a.ts': [[1, 'Killed']] }));
    execFileSync('touch', ['-d', '1 minute ago', path.join(repo, 'web/out/m.json'), path.join(repo, 'web/src/a.ts')]);
    write('web/src/a.spec.ts', 'test();\n');
    expect(gate()).toMatchObject({ status: 'not_measured', reason: expect.stringContaining('古い') });
  });
  test('Java は、変異の候補があるはずのクラスだけを測定漏れとする', () => {
    write('api/out/0/m.xml', '');
    write(JAVA, 'interface A { int a(); }\n');
    write('api/out/0/m.xml', '<mutations/>');
    expect(gate('api').status).toBe('not_applicable');
    write(JAVA, 'class A { int a() { return b + 1; } }\n');
    write('api/out/0/m.xml', '<mutations/>');
    expect(gate('api')).toMatchObject({ status: 'not_measured', findings: [{ file: JAVA }] });
  });
  test('ツールの設定で変異を入れないクラスは、測定漏れとしない', () => {
    const code = (name: string) => `class ${name} { int a() { return b + 1; } }\n`;
    write('api/src/main/java/app/WebConfiguration.java', code('WebConfiguration'));
    write('api/out/0/m.xml', '<mutations/>');
    expect(gate('api').status).toBe('not_applicable');
    write('api/src/main/java/app/B.java', code('B'));
    write('api/out/0/m.xml', '<mutations/>');
    expect(gate('api')).toMatchObject({ status: 'not_measured', findings: [{ file: 'api/src/main/java/app/B.java' }] });
  });
  test('分けて実行した結果をまとめ、重なったファイルの変異は二重に数えない', () => {
    write(JAVA, 'class A { int a() { return b + 1; } }\n');
    const text = pit([1, 'KILLED'], [1, 'SURVIVED']);
    write('api/out/0/m.xml', text);
    write('api/out/1/m.xml', text);
    expect(gate('api')).toMatchObject({ status: 'fail', total: 2, covered: 1 });
  });
  test('毎回は実行しない設定なら、レポートがないときに判定せず、重要ロジックの変更だけを知らせる', () => {
    git('switch', '-q', 'main');
    execFileSync('sed', ['-i', 's/criticalMin: 90 }/criticalMin: 90, required: false }/', path.join(repo, 'quality-meter.yml')]);
    git('commit', '-qam', 'optional');
    git('switch', '-q', 'work');
    git('merge', '-q', 'main');
    write('web/src/a.ts', 'changed();\nkeep();\n');
    write(JAVA, 'class A { int a() { return b + 1; } }\n');
    expect(gate()).toMatchObject({ status: 'not_applicable', reason: expect.stringContaining('実行していない') });
    expect(check(repo, 'main', '2026-12-26').warnings).toEqual([expect.stringMatching(`重要ロジック.*${JAVA}`)]);
    write('api/out/0/m.xml', '<mutations/>');
    expect(gate('api').status).toBe('not_measured');
  });
  test('変更したソースだけを、各ツールに渡す形で出す', () => {
    write('web/src/a.ts', 'changed();\n');
    write('web/src/a.spec.ts', 'test();\n');
    write(JAVA, 'class A { }\n');
    expect(mutationTargets(repo, 'main', 'web')).toBe('src/a.ts');
    expect(mutationTargets(repo, 'main', 'api')).toBe('app.A*');
  });
});
