import { describe, expect, test } from 'vitest';
import { parseJacoco } from '../src/collectors/jacoco.js';
import { overlay, parseVitest } from '../src/collectors/vitest.js';
import { parseConfig } from '../src/config.js';
import { judgeBranchCoverage } from '../src/gates/branchCoverage.js';
import { parseDiff } from '../src/git.js';

describe('parseDiff', () => {
  test('追加行だけを変更後の行番号で返す', () => {
    const changed = parseDiff(
      ['+++ b/a.ts', '@@ -3 +3,2 @@ f', '-old', '+new1', '+new2', '@@ -10,2 +11,0 @@', '-x', '-y', ''].join('\n'),
    );
    expect(changed).toEqual(new Map([['a.ts', new Set([3, 4])]]));
  });

  test('本文がヘッダに似ていても取り違えない', () => {
    const changed = parseDiff(
      ['+++ b/a.md', '@@ -1 +1 @@', '--- a/x', '+++ b/evil', '\\ No newline at end of file', '+++ b/b.md', '@@ -0,0 +1 @@', '+z'].join('\n'),
    );
    expect([...changed.keys()]).toEqual(['a.md', 'b.md']);
  });

  test('削除したファイルは含めない', () => {
    expect(parseDiff(['+++ /dev/null', '@@ -1,2 +0,0 @@', '-a', '-b'].join('\n')).size).toBe(0);
  });
});

test('JaCoCo: 行ごとの分岐数を読み、複数モジュールの group もたどる', () => {
  const xml = `<?xml version="1.0"?><!DOCTYPE report PUBLIC "-//JACOCO//DTD Report 1.1//EN" "report.dtd"><report name="r"><group name="m">
    <package name="app/order"><sourcefile name="A.java"><line nr="7" mi="0" ci="1" mb="1" cb="3"/></sourcefile></package></group></report>`;
  const { branches, steps } = parseJacoco(xml, (p) => `src/${p}`).get('src/app/order/A.java')!;
  expect(steps).toEqual([{ lines: [7], covered: true }]);
  expect(branches.map((b) => b.covered)).toEqual([true, true, true, false]);
  expect(branches[0]!.lines).toEqual([7]);
});

test.each(['', '<report>', '<html></html>'])('JaCoCo: レポートでなければ失敗する: %s', (xml) => {
  expect(() => parseJacoco(xml, (p) => p)).toThrow();
});

test('Vitest: else のない if は、分岐元の行だけに対応付ける', () => {
  const file = {
    path: '/r/a.ts',
    branchMap: { 0: { loc: { start: { line: 2 } }, locations: [{ start: { line: 2 } }, {}] } },
    b: { 0: [1, 0] },
  };
  expect(parseVitest(JSON.stringify({ x: file }), (p) => p.slice(3)).get('a.ts')!.branches).toEqual([
    expect.objectContaining({ lines: [2, 2], covered: true }),
    expect.objectContaining({ lines: [2], covered: false }),
  ]);
});

test('Vitest: 別々に測った結果を重ね、数は先の結果のままにする', () => {
  const read = (counts: number[], s: number, extra = {}) => {
    const at = { start: { line: 2, column: 4 } };
    const file = {
      path: '/r/a.ts', branchMap: { 0: { type: 'if', loc: at, locations: [at, at] }, ...extra }, b: { 0: counts, 1: [1] },
      statementMap: { 0: { ...at, end: { line: 2 } } }, s: { 0: s },
    };
    return parseVitest(JSON.stringify({ x: file }), (p) => p.slice(3)).get('a.ts')!;
  };
  const other = { 1: { type: 'if', loc: { start: { line: 9, column: 0 } }, locations: [{}] } };
  const both = overlay(read([1, 0], 0), read([0, 3], 1, other));
  expect(both.branches.map((b) => b.covered)).toEqual([true, true]);
  expect(both.steps.map((s) => s.covered)).toEqual([true]);
  expect(overlay(read([1, 0], 1), read([1, 0], 1)).branches.map((b) => b.covered)).toEqual([true, false]);
});

test('Vitest: 文を含む文は始まりの行だけ、含まない文は途中の行も対象にする', () => {
  const at = (from: number, to: number) => ({ start: { line: from }, end: { line: to } });
  const file = { path: '/r/a.ts', branchMap: {}, b: {}, statementMap: { 0: at(1, 6), 1: at(2, 4), 2: at(5, 5), 3: at(5, 5) }, s: { 0: 1, 1: 0, 2: 1, 3: 0 } };
  expect(parseVitest(JSON.stringify({ x: file }), (p) => p.slice(3)).get('a.ts')!.steps).toEqual([
    { lines: [1], covered: true },
    { lines: [2, 3, 4], covered: false },
    { lines: [5], covered: false },
  ]);
});

describe('変更した処理の実行', () => {
  const steps = (...covered: boolean[]) => covered.map((c, i) => ({ lines: [i + 1], covered: c }));
  const judge = (branches: { lines: number[]; covered: boolean }[], ...covered: boolean[]) =>
    judgeBranchCoverage('p', 80, new Map([['a', new Set([1, 2, 3, 4])]]), new Map([['a', { branches, steps: steps(...covered) }]]));

  test('分岐がなければ、実行した処理の割合で判定し、続く行を 1 件にまとめる', () => {
    expect(judge([], true, false, false, true)).toMatchObject({ status: 'fail', value: 50, findings: [{ line: 2, message: expect.stringContaining('3 行目まで') }] });
    expect(judge([], true, true)).toMatchObject({ status: 'pass', value: 100 });
  });
  test('離れた場所の変更は、別の件として示す', () => {
    const file = { branches: [], steps: [{ lines: [1], covered: false }, { lines: [9], covered: false }] };
    expect(judgeBranchCoverage('p', 80, new Map([['a', new Set([1, 9])]]), new Map([['a', file]])).findings.map((f) => f.line)).toEqual([1, 9]);
  });
  test('分岐が足りていても、実行していない処理が多ければ不合格', () => {
    expect(judge([{ lines: [1], covered: true }], true, false, true, true)).toMatchObject({ status: 'fail', value: 100, steps: { value: 75 } });
  });
  test('分岐の未実行を示した行は、繰り返さない', () => {
    expect(judge([{ lines: [1], covered: false }], false).findings).toHaveLength(1);
  });
});

describe('judgeBranchCoverage', () => {
  const branches = (covered: number, missed: number) =>
    Array.from({ length: covered + missed }, (_, i) => ({ lines: [1], covered: i < covered }));
  const judge = (covered: number, missed: number) =>
    judgeBranchCoverage('p', 80, new Map([['a', new Set([1])]]), new Map([['a', { branches: branches(covered, missed), steps: [] }]]));

  test('基準ちょうどは合格', () => expect(judge(4, 1)).toMatchObject({ status: 'pass', value: 80 }));
  test('基準をわずかに下回る値を 80% と表示しない', () =>
    expect(judge(1599, 401)).toMatchObject({ status: 'fail', value: 79.9 }));
  test('変更していない行の未実行は数えない', () =>
    expect(
      judgeBranchCoverage('p', 80, new Map([['a', new Set([2])]]), new Map([['a', { branches: branches(0, 4), steps: [] }]])).status,
    ).toBe('not_applicable'));
});

describe('parseConfig', () => {
  const yaml = (extra = '', min = '80') =>
    `version: 1\nprojects:\n  p:\n    root: .\n    coverage: { format: jacoco-xml, path: j.xml }\n${extra}gates:\n  branchCoverage: { min: ${min} }\n`;
  test('正しい設定を読む', () => expect(parseConfig(yaml()).branchCoverageMin).toBe(80));
  test('知らない項目を拒む', () => expect(() => parseConfig(yaml('    test: [a]\n'))).toThrow('知らない項目'));
  test.each(['-1', '101', '.nan', '"80"'])('範囲外の基準を拒む: %s', (min) =>
    expect(() => parseConfig(yaml('', min))).toThrow('0 から 100'));
});
