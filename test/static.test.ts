import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { BASELINE_FILE, formatBaseline, parseBaseline } from '../src/baseline.js';
import { check, collectBaseline } from '../src/check.js';
import { parseSarif } from '../src/collectors/sarif.js';
import { parseConfig } from '../src/config.js';

const sarif = (results: unknown[] | undefined, extra = {}, rules: unknown[] = []) =>
  JSON.stringify({ version: '2.1.0', runs: [{ tool: { driver: { name: 'T', rules } }, results, ...extra }] });
const at = (uri: string, startLine: number, more = {}) => ({
  ruleId: 'R', level: 'error', message: { text: 'm' },
  locations: [{ physicalLocation: { artifactLocation: { uri }, region: { startLine } } }], ...more,
});

describe('parseSarif', () => {
  test('重さは level、規則の既定値、深刻度の点数の順に決まる', () => {
    const rules = [{ id: 'A', defaultConfiguration: { level: 'error' } }, { id: 'B', properties: { 'security-severity': '7.5' } }];
    const results = [{ ruleId: 'A', ruleIndex: 0 }, { ruleId: 'B', level: 'note' }, { ruleId: 'C' }, { ruleId: 'A', level: 'none' }];
    expect(parseSarif(sarif(results, {}, rules)).map((f) => f.severity)).toEqual(['error', 'error', 'warning', 'note']);
  });
  test('合格を表す結果は指摘に数えない', () => expect(parseSarif(sarif([{ ruleId: 'A', kind: 'pass' }]))).toEqual([]));
  test('uriBaseId を絶対パスに直す', () => {
    const r = at('src/a.ts', 1);
    (r.locations[0]!.physicalLocation.artifactLocation as { uriBaseId?: string }).uriBaseId = 'ROOT';
    expect(parseSarif(sarif([r], { originalUriBaseIds: { ROOT: { uri: 'file:///w/x/' } } }))[0]!.uri).toBe('file:///w/x/src/a.ts');
  });
  test.each([
    ['解析の失敗', sarif([], { invocations: [{ executionSuccessful: false }] })],
    ['結果の省略', sarif(undefined)],
    ['別の形式', '{}'],
  ])('%sを、指摘なしと取り違えない', (_, text) => expect(() => parseSarif(text)).toThrow());
});

test('静的解析を判定するなら、レポートの指定が1つは必要', () => {
  const yaml = 'version: 1\nprojects:\n  p: { root: ., coverage: { format: jacoco-xml, path: j } }\ngates:\n  branchCoverage: { min: 0 }\n  staticAnalysis: { maxNew: 0, severity: error }\n';
  expect(() => parseConfig(yaml)).toThrow('sarif に静的解析のレポート');
});

test('壊れた記録を、記録なしと取り違えない', () => expect(() => parseBaseline('{}')).toThrow());

describe('判定', () => {
  let repo: string;
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: repo });
  const write = (f: string, text: string) => {
    mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    writeFileSync(path.join(repo, f), text);
  };
  const report = (...results: unknown[]) => write('out/r.sarif', sarif(results));
  const gate = () => check(repo, 'main').gates.find((g) => g.id === 'staticAnalysis')!;
  const A = 'src/main/java/app/A.java';

  beforeEach(() => {
    repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qm-')));
    git('init', '-q', '-b', 'main');
    write('.gitignore', 'out/\n');
    write('quality-meter.yml', 'version: 1\nprojects:\n  p:\n    root: .\n    coverage: { format: vitest-json, path: out/c.json }\n    sarif: [out/r.sarif]\ngates:\n  branchCoverage: { min: 0 }\n  staticAnalysis: { maxNew: 0, severity: error }\n');
    write(A, 'class A {\n  bad();\n}\n');
    report(at('app/A.java', 2)); // SpotBugs と同じく、パッケージからのパスで書く
    write(BASELINE_FILE, formatBaseline(collectBaseline(repo)));
    git('add', '.');
    git('commit', '-qm', 'base');
    git('switch', '-qc', 'work');
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  test('レポートの指定がないプロジェクトは、合格ではなく対象なしとして理由を出す', () => {
    write('quality-meter.yml', 'version: 1\nprojects:\n  p: { root: ., coverage: { format: vitest-json, path: out/c.json }, sarif: [out/r.sarif] }\n  q: { root: other, coverage: { format: vitest-json, path: out/c.json } }\ngates:\n  branchCoverage: { min: 0 }\n  staticAnalysis: { maxNew: 0, severity: error }\n');
    git('add', '-A');
    git('commit', '-qm', 'two');
    git('switch', '-qc', 'two');
    write('other/a.ts', 'x');
    const other = check(repo, 'work').gates.find((g) => g.id === 'staticAnalysis' && g.project === 'q');
    expect(other).toMatchObject({ status: 'not_applicable', reason: '設定にレポートの指定がないため、判定していません' });
  });
  test('行がずれただけの既存の指摘は、新規に数えない', () => {
    write(A, 'class A {\n\n\n    bad();\n}\n');
    report(at('app/A.java', 4));
    expect(gate()).toMatchObject({ status: 'pass', value: 0 });
  });
  test('ファイルを改名しても、既存の指摘は新規に数えない', () => {
    renameSync(path.join(repo, A), path.join(repo, 'src/main/java/app/B.java'));
    git('add', '-A');
    report(at('app/B.java', 2));
    expect(gate().status).toBe('pass');
  });
  test('既存と同じ書き方を増やせば、増えた分を新規に数える', () => {
    write(A, 'class A {\n  bad();\n  bad();\n}\n');
    report(at('app/A.java', 2), at('app/A.java', 3));
    expect(gate()).toMatchObject({ status: 'fail', value: 1, findings: [{ file: A, line: 3 }] });
  });
  test('抑制コメントで隠しても新規に数える', () => {
    write(A, 'class A {\n  bad();\n  worse();\n}\n');
    report(at('app/A.java', 2), at('app/A.java', 3, { suppressions: [{ kind: 'inSource' }] }));
    expect(gate().status).toBe('fail');
    expect(gate().findings[0]!.message).toContain('抑制');
  });
  test('基準より軽い指摘は数えない', () => {
    write(A, 'class A {\n  meh();\n}\n');
    report(at('app/A.java', 2, { level: 'warning' }));
    expect(gate().status).toBe('pass');
  });
  test('同じ変更の中で既存の記録に足しても効かない', () => {
    write(A, 'class A {\n  bad();\n  worse();\n}\n');
    report(at('app/A.java', 2), at('app/A.java', 3));
    write(BASELINE_FILE, formatBaseline(collectBaseline(repo)));
    expect(gate().status).toBe('fail');
  });
  test('行の削除だけの変更でも判定する', () => {
    write(A, 'class A {\n}\n');
    report(at('app/A.java', 1));
    expect(gate().status).toBe('fail');
  });
  test('レポートがなければ不合格', () => {
    write(A, 'class A {\n}\n');
    rmSync(path.join(repo, 'out'), { recursive: true });
    expect(gate().status).toBe('not_measured');
  });
});
