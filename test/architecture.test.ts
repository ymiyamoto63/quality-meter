import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parseDepcruise } from '../src/collectors/depcruise.js';
import { parseArchitectureTests } from '../src/collectors/junit.js';

// 検証用アプリにわざと違反を入れて得た、実際のレポート
const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
const locate = (name: string, file: string) => `${name}|${file}`;

test('dependency-cruiser の依存と循環の違反を読む', () => {
  const { rules, issues } = parseDepcruise(fixture('depcruise.json'), 'frontend');
  expect(rules).toEqual(['no-circular', 'logic-not-to-vue']);
  expect(issues).toMatchObject([
    { rule: 'logic-not-to-vue', file: 'frontend/src/quantity.ts', snippet: 'frontend/src/quantity.ts → frontend/src/OrderForm.vue' },
    { rule: 'no-circular', file: 'frontend/src/OrderForm.vue' },
  ]);
});

describe('dependency-cruiser', () => {
  const report = (violations: unknown[], more = {}) =>
    JSON.stringify({ summary: { violations, totalCruised: 3, ruleSetUsed: { forbidden: [{ name: 'c' }] }, ...more } });
  const cycle = (names: string[], severity = 'error') =>
    ({ from: names[0], to: names[1], rule: { name: 'c', severity }, cycle: names.map((name) => ({ name })) });

  test('同じ循環は、どのファイルから報告されても同じ違反とみなす', () => {
    const [a, b] = parseDepcruise(report([cycle(['a', 'b', 'c']), cycle(['c', 'a', 'b'])]), '.').issues;
    expect(a!.snippet).toBe('a → b → c → a');
    expect(b!.snippet).toBe(a!.snippet);
  });
  test('既知として隠された違反は数え、警告は数えない', () => {
    expect(parseDepcruise(report([cycle(['a', 'b'], 'ignore'), cycle(['a', 'c'], 'warn')]), '.').issues).toHaveLength(1);
  });
  test('1 ファイルも解析していなければ、違反なしと取り違えない', () =>
    expect(() => parseDepcruise(report([], { totalCruised: 0 }), '.')).toThrow());
});

test('ArchUnit の違反を、行番号に左右されない形で読む', () => {
  const { rules, issues } = parseArchitectureTests(fixture('ArchitectureTest.xml'), locate);
  expect(rules).toEqual(['ArchitectureTest.業務ルールは画面の入口に依存しない']);
  expect(issues).toHaveLength(1);
  expect(issues[0]).toMatchObject({ file: 'com.example.order.OrderPolicy.canOrder|OrderPolicy.java', line: 8 });
  expect(issues[0]!.snippet).toMatch(/in \(OrderPolicy\.java\)$/);
});

test('Spring Modulith の循環と内部参照を、別々の違反として読む', () => {
  const { rules, issues } = parseArchitectureTests(fixture('ModuleTest.xml'), locate);
  expect(rules).toEqual(['ModuleTest.verify']);
  expect(issues.map((i) => i.snippet)).toEqual([
    'Cycle detected: Slice a -> Slice b -> Slice a',
    expect.stringMatching(/^Module 'b' depends on non-exposed type .*Hidden within module 'a'! Method .*\(Use\.java\)$/),
  ]);
});

const junit = (inner: string) => `<testsuite><testcase name="r" classname="p.T">${inner}</testcase></testsuite>`;
test('違反以外の失敗を、違反なしと取り違えない', () =>
  expect(() => parseArchitectureTests(junit('<error type="java.lang.IllegalStateException">boom</error>'), locate)).toThrow('T.r'));
test('止められた規則は、検査したとみなさない', () =>
  expect(parseArchitectureTests(junit('<skipped/>'), locate).rules).toEqual([]));
