import type { Assertion, TestCase } from '../collectors/testCode.js';
import type { Exempt } from '../exceptions.js';
import type { Finding, GateResult } from '../types.js';
import { settle } from './settle.js';

export interface Located extends TestCase { file: string }

/** 変更に関わるファイル1つの、変更前か変更後の内容。 */
export interface Snapshot {
  tests: Located[];
  /** ファイルごとのモック。 */
  mocks: Map<string, string[]>;
  /** テスト以外のソースにある、測定から外す指定。 */
  exclusions: Map<string, { line: number; text: string }[]>;
}

/** これより似ていなければ、名前の変わった同じテストとはみなさない。 */
const SIMILAR = 0.6;

export function judgeTestWeakening(
  project: string,
  threshold: number,
  before: Snapshot,
  after: Snapshot,
  originalPath: (file: string) => string,
  exempt: Exempt,
): GateResult {
  const detected: Finding[] = [];
  const notices: Finding[] = [];
  const { pairs, removed, added } = matchTests(before.tests, after.tests, originalPath);

  for (const test of removed) {
    detected.push({ file: test.file, line: test.line, rule: 'testRemoved', target: test.name, message: `テストがなくなりました: ${test.name}(行番号は変更前)` });
  }
  for (const [old, now] of pairs) compare(old, now, detected, notices);
  detected.push(...sharedRemoved(pairs));
  // 新しいテストに付いた only も、既存のテストを止める
  for (const test of added.filter((t) => t.markers.includes('only'))) detected.push(disabled(test, ['only']));

  for (const [file, exclusions] of after.exclusions) {
    const known = (before.exclusions.get(originalPath(file)) ?? []).map((e) => e.text);
    for (const { line, text } of subtract(exclusions, known, (e) => e.text)) {
      detected.push({ file, line, rule: 'measurementExcluded', target: text, message: `測定から外す指定が増えました: ${text}` });
    }
  }
  for (const [file, mocks] of after.mocks) {
    const known = before.mocks.get(originalPath(file));
    for (const mock of known ? subtract(mocks, known, (m) => m) : []) notices.push({ file, message: `モックが増えました: ${mock}` });
  }

  const result = settle(
    { id: 'testWeakening', project, threshold }, detected, exempt,
    (count) => `理由の記録がないテストの弱体化が ${count} 件(基準 ${threshold} 件以下)`,
  );
  return { ...result, notices };
}

function matchTests(before: Located[], after: Located[], originalPath: (file: string) => string) {
  const pairs: [Located, Located][] = [];
  let olds = before;
  let news = after;
  const take = (same: (a: Located, b: Located) => boolean): void => {
    const rest: Located[] = [];
    for (const old of olds) {
      const now = news.find((n) => same(old, n));
      if (now) {
        pairs.push([old, now]);
        news = news.filter((n) => n !== now);
      } else rest.push(old);
    }
    olds = rest;
  };
  take((a, b) => a.name === b.name && a.file === originalPath(b.file));
  take((a, b) => a.name === b.name);

  const candidates = olds
    .flatMap((old) => news.map((now) => ({ old, now, score: similarity(old.body, now.body) })))
    .filter((c) => c.score >= SIMILAR)
    .sort((a, b) => b.score - a.score);
  for (const { old, now } of candidates) {
    if (!olds.includes(old) || !news.includes(now)) continue;
    pairs.push([old, now]);
    olds = olds.filter((t) => t !== old);
    news = news.filter((t) => t !== now);
  }
  return { pairs, removed: olds, added: news };
}

function similarity(a: string, b: string): number {
  const words = (s: string) => s.match(/[\p{L}\p{N}_$]+/gu) ?? [];
  const [x, y] = [words(a), words(b)];
  if (x.length + y.length === 0) return 0;
  const common = x.length - subtract(x, y, (w) => w).length;
  return (2 * common) / (x.length + y.length);
}

function compare(old: Located, now: Located, detected: Finding[], notices: Finding[]): void {
  const place = { file: now.file, line: now.line, target: now.name };
  const markers = subtract(now.markers, old.markers, (m) => m);
  if (markers.length > 0) detected.push(disabled(now, markers));

  if (old.cases !== undefined && now.cases !== undefined && now.cases < old.cases) {
    detected.push({ ...place, rule: 'caseRemoved', message: `テストの入力が ${old.cases} 件から ${now.cases} 件に減りました: ${now.name}` });
  }
  // 前後の処理へ移した検証は、減ったとみなさない
  const moved = Math.max(0, now.shared.length - old.shared.length);
  if (now.assertions.length + moved < old.assertions.length) {
    detected.push({
      ...place, rule: 'assertionRemoved',
      message: `検証が ${old.assertions.length} 件から ${now.assertions.length} 件に減りました: ${now.name}`,
    });
  }
  for (const [a, b] of matchAssertions(old.assertions, now.assertions)) {
    const change = `${show(a)} から ${show(b)}`;
    if (b.strength < a.strength) {
      detected.push({ ...place, rule: 'assertionWeakened', message: `検証が緩くなりました(${change}): ${now.name}` });
    } else if (a.subject === b.subject && a.matcher === b.matcher) {
      notices.push({ ...place, message: `期待する内容が変わりました(${change}): ${now.name}` });
    }
  }
}

/** 前後の処理の検証の減少。同じ範囲のテストの数だけ繰り返さず、1 件にまとめる。テストの本文へ移したものは除く。 */
function sharedRemoved(pairs: [Located, Located][]): Finding[] {
  const found = new Map<string, Finding>();
  for (const [old, now] of pairs) {
    const lost = old.shared.length - now.shared.length;
    if (lost <= 0 || now.assertions.length - old.assertions.length >= lost) continue;
    const target = `${now.name.split(' > ').slice(0, -1).join(' > ') || now.file} の前後の処理`;
    const message = `前後の処理の検証が ${old.shared.length} 件から ${now.shared.length} 件に減りました: ${target}`;
    found.set(`${now.file} ${target}`, { file: now.file, line: now.line, rule: 'assertionRemoved', target, message });
  }
  return [...found.values()];
}

/** 変わった検証だけを、同じ対象どうし、残りは強い順に組にする。書き直しで順序が変わっても、全体の強さが保たれていれば緩和とみなさない。 */
function matchAssertions(before: Assertion[], after: Assertion[]): [Assertion, Assertion][] {
  const text = (a: Assertion) => JSON.stringify([a.subject, a.matcher, a.expected]);
  let news = subtract(after, before.map(text), text);
  const olds = subtract(before, after.map(text), text);
  const pairs: [Assertion, Assertion][] = [];
  const take = (old: Assertion, now: Assertion | undefined): boolean => {
    if (!now) return false;
    pairs.push([old, now]);
    news = news.filter((n) => n !== now);
    return true;
  };
  const rest = olds.filter((o) => !take(o, news.find((n) => n.subject === o.subject)));
  const byStrength = (a: Assertion, b: Assertion) => b.strength - a.strength;
  news.sort(byStrength);
  for (const old of rest.sort(byStrength)) take(old, news[0]);
  return pairs;
}

function disabled(test: Located, markers: string[]): Finding {
  const effect = markers.includes('only') ? 'ほかのテストが実行されなくなる指定です' : 'テストを止める指定が増えました';
  return { file: test.file, line: test.line, rule: 'testDisabled', target: test.name, message: `${effect}(${markers.join('、')}): ${test.name}` };
}

function show({ matcher, expected }: Assertion): string {
  const text = `${matcher}(${expected.replace(/^\((.*)\)$/, '$1')})`;
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/** 重複を数えながら、known にないものだけを残す。 */
function subtract<T>(items: T[], known: string[], text: (item: T) => string): T[] {
  const rest = new Map<string, number>();
  for (const k of known) rest.set(k, (rest.get(k) ?? 0) + 1);
  return items.filter((item) => {
    const count = rest.get(text(item)) ?? 0;
    rest.set(text(item), count - 1);
    return count <= 0;
  });
}
