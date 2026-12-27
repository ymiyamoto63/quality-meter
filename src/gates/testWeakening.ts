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
/** 検証の移り先とみなすのに必要な、元のテストの本文と検証のうち、移り先にも現れる語の割合。 */
const HOLDS_BODY = 0.5;
const HOLDS_ASSERTIONS = 0.8;
/** jqwik が、指定のないときに試す数。 */
const DEFAULT_TRIES = 1000;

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

  const moved = rearrangement(pairs, added);
  for (const test of removed) {
    const to = moved(test, { assertions: test.assertions, amount: size(test) });
    if (to) notices.push(rearranged(test.name, to));
    else detected.push({ file: test.file, line: test.line, rule: 'testRemoved', target: test.name, message: `テストがなくなりました: ${test.name}(行番号は変更前)` });
  }
  for (const [old, now] of pairs) compare(old, now, moved, detected, notices);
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
    { id: 'testWeakening', project, threshold }, onePerChange(detected), exempt,
    (count) => `理由の記録がないテストの弱体化が ${count} 件(基準 ${threshold} 件以下)`,
  );
  return { ...result, notices: onePerChange(notices) };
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

function words(text: string): string[] {
  return text.match(/[\p{L}\p{N}_$]+/gu) ?? [];
}

function similarity(a: string, b: string): number {
  const [x, y] = [words(a), words(b)];
  if (x.length + y.length === 0) return 0;
  const common = x.length - subtract(x, y, (w) => w).length;
  return (2 * common) / (x.length + y.length);
}

/** 直接書かれた入力の数。数えられなければ 1 とみなす。 */
function repeats({ cases }: TestCase): number {
  return Array.isArray(cases) ? cases.length : 1;
}

/** 検証の量。まとめて一致を確かめる検証は、並べた値の数だけ確かめているとみなす。 */
function weight(assertions: Assertion[]): number {
  return assertions.reduce((sum, a) => sum + (a.strength === 2 ? (a.values ?? 1) : 1), 0);
}

function size(test: TestCase): number {
  return weight(test.assertions) * repeats(test);
}

interface Lost {
  assertions: Assertion[];
  /** なくなった入力。 */
  cases?: string[];
  amount: number;
}
type Moved = (test: Located, lost: Lost) => Located[] | undefined;

/** なくなった検証の移り先を、検証が増えたテストの中から探す。同じ増加分を、二度は数えない。 */
function rearrangement(pairs: [Located, Located][], added: Located[]): Moved {
  const gains = [
    ...added.map((test) => ({ test, left: size(test) })),
    ...pairs.map(([old, now]) => ({ test: now, left: size(now) - size(old) })),
  ].filter((g) => g.left > 0 && g.test.markers.length === 0);

  return (test, { assertions, cases = [], amount }) => {
    const wanted = [...assertions.flatMap((a) => words(`${a.subject} ${a.matcher} ${a.expected}`)), ...cases.flatMap(words)];
    if (wanted.length === 0) return undefined;
    const targets = gains.filter((g) => g.left > 0 && g.test.name !== test.name && contained(words(test.body), holds(g.test)) >= HOLDS_BODY);
    // 複数のテストに分けた場合があるため、移り先を合わせて比べる
    if (contained(wanted, new Set(targets.flatMap((g) => [...holds(g.test)]))) < HOLDS_ASSERTIONS) return undefined;
    if (targets.reduce((sum, g) => sum + g.left, 0) < amount) return undefined;
    let rest = amount;
    const used: Located[] = [];
    for (const target of targets) {
      if (rest <= 0) break;
      const taken = Math.min(rest, target.left);
      target.left -= taken;
      rest -= taken;
      used.push(target.test);
    }
    return used;
  };
}

function holds(test: TestCase): Set<string> {
  return new Set([test.body, ...test.assertions.map((a) => `${a.subject} ${a.matcher} ${a.expected}`), ...(Array.isArray(test.cases) ? test.cases : [])].flatMap(words));
}

function contained(wanted: string[], held: Set<string>): number {
  return wanted.length === 0 ? 1 : wanted.filter((w) => held.has(w)).length / wanted.length;
}

function rearranged(from: string, to: Located[]): Finding {
  const names = [...new Set(to.map((t) => t.name))].join('、');
  return { file: to[0]!.file, line: to[0]!.line, message: `検証を別のテストへ移したとみなしました(検証の数は減っていません): ${from} から ${names}` };
}

function compare(old: Located, now: Located, moved: Moved, detected: Finding[], notices: Finding[]): void {
  const place = { file: now.file, line: now.line, target: now.name };
  const markers = subtract(now.markers, old.markers, (m) => m);
  if (markers.length > 0) detected.push(disabled(now, markers));
  compareCases(old, now, moved, detected, notices);

  // 入力どうしは別に比べる。片方だけが入力を変えて繰り返すなら、繰り返しの分も検証の数に入れる
  const both = old.cases !== undefined && now.cases !== undefined;
  const [oldTimes, nowTimes] = both ? [1, 1] : [repeats(old), repeats(now)];
  const [oldCount, nowCount] = [old.assertions.length * oldTimes, now.assertions.length * nowTimes];
  // 前後の処理へ移した検証は、減ったとみなさない
  const toShared = Math.max(0, now.shared.length - old.shared.length);
  const lost = oldCount - nowCount - toShared;
  if (lost > 0) {
    const gone = subtract(old.assertions, now.assertions.map(identity), identity);
    const merged = weight(now.assertions) * nowTimes + toShared >= weight(old.assertions) * oldTimes
      && contained(gone.flatMap((a) => words(`${a.subject} ${a.expected}`)), holds(now)) >= HOLDS_ASSERTIONS;
    const to = merged ? undefined : moved(old, { assertions: gone, amount: lost });
    if (merged) notices.push({ ...place, message: `検証を 1 つにまとめたとみなしました(検証は ${oldCount} 件から ${nowCount} 件): ${now.name}` });
    else if (to) notices.push(rearranged(now.name, to));
    else detected.push({ ...place, rule: 'assertionRemoved', message: `検証が ${oldCount} 件から ${nowCount} 件に減りました: ${now.name}` });
  }
  for (const [a, b] of matchAssertions(old.assertions, now.assertions)) {
    const change = `${show(a)} から ${show(b)}`;
    // 共通の関数の変更は、使っているテストの数だけ繰り返さない
    const target = a.helper !== undefined && a.helper === b.helper ? `共通の関数 ${b.helper}` : now.name;
    if (b.conditional && !a.conditional) {
      detected.push({ ...place, target, rule: 'assertionWeakened', message: `条件が成り立ったときだけ実行される検証になりました(${show(b)}): ${target}` });
    } else if (b.strength < a.strength) {
      detected.push({ ...place, target, rule: 'assertionWeakened', message: `検証が緩くなりました(${change}): ${target}` });
    } else if (a.subject === b.subject && a.matcher === b.matcher && a.expected !== b.expected) {
      notices.push({ ...place, target, rule: 'expectationChanged', message: `期待する内容が変わりました(${change}): ${target}` });
    }
  }
}

function compareCases(old: Located, now: Located, moved: Moved, detected: Finding[], notices: Finding[]): void {
  const place = { file: now.file, line: now.line, target: now.name };
  if (typeof old.tries !== 'undefined' && typeof now.tries === 'number' && now.tries < triesIn(old.tries)) {
    detected.push({ ...place, rule: 'caseRemoved', message: `自動で試す入力が ${triesIn(old.tries)} 件から ${now.tries} 件に減りました: ${now.name}` });
  }
  if (!Array.isArray(old.cases)) return;
  if (now.cases === 'unknown') {
    notices.push({ ...place, message: `テストの入力の数を読み取れなくなりました(変更前は ${old.cases.length} 件): ${now.name}` });
  }
  if (!Array.isArray(now.cases)) return;
  const gone = subtract(old.cases, now.cases, (c) => c);
  const fresh = subtract(now.cases, old.cases, (c) => c);
  const lost = old.cases.length - now.cases.length;
  if (lost > 0) {
    const to = moved(old, { assertions: [], cases: gone, amount: lost * weight(old.assertions) });
    if (to) notices.push(rearranged(now.name, to));
    else detected.push({ ...place, rule: 'caseRemoved', message: `テストの入力が ${old.cases.length} 件から ${now.cases.length} 件に減りました: ${now.name}` });
    return;
  }
  // 入力の行には期待値が並ぶことが多い
  for (const [i, row] of gone.entries()) {
    notices.push({ ...place, rule: 'expectationChanged', message: `テストの入力か、期待する内容が変わりました(${short(row)} から ${short(fresh[i]!)}): ${now.name}` });
  }
}

function triesIn(tries: number | 'default'): number {
  return tries === 'default' ? DEFAULT_TRIES : tries;
}

/** 同じ共通の関数の変更は 1 件にまとめる。 */
function onePerChange(findings: Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter((f) => {
    const key = `${f.file} ${f.message}`;
    return !f.target?.startsWith('共通の関数 ') || (!seen.has(key) && seen.add(key));
  });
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
  let news = subtract(after, before.map(identity), identity);
  const olds = subtract(before, after.map(identity), identity);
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

function identity(a: Assertion): string {
  return JSON.stringify([a.subject, a.matcher, a.expected, a.conditional]);
}

function disabled(test: Located, markers: string[]): Finding {
  const effect = markers.includes('only') ? 'ほかのテストが実行されなくなる指定です' : 'テストを止める指定が増えました';
  return { file: test.file, line: test.line, rule: 'testDisabled', target: test.name, message: `${effect}(${markers.join('、')}): ${test.name}` };
}

function show({ matcher, expected }: Assertion): string {
  return short(`${matcher}(${expected.replace(/^\((.*)\)$/, '$1')})`);
}

function short(text: string): string {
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
