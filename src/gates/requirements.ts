import type { E2eTest, EvidenceKind, Outcome } from '../collectors/playwright.js';
import { CRITERION_ID, type Criterion, type SpecProblem, type Specification } from '../collectors/specification.js';
import type { Exempt } from '../exceptions.js';
import type { Finding, GateResult } from '../types.js';
import { partition, settle } from './settle.js';

/** リポジトリ全体で1つだけ判定するため、プロジェクト名の代わりに使う。例外ファイルでもこの名前で書く。 */
export const WHOLE = '全体';

/** 受け入れ基準 1 件と、それを確かめたテスト。 */
export interface Confirmation {
  criterion: Criterion;
  confirmed: boolean;
  tests: E2eTest[];
}

export const EVIDENCE_NAME: Record<EvidenceKind, string> = { screenshot: '画面ショット', video: '動画' };

const REASON: Record<Exclude<Outcome, 'passed'>, { rule: string; text: string }> = {
  failed: { rule: 'testFailed', text: 'テストが失敗しています' },
  'expected-failure': { rule: 'testFailed', text: '失敗する前提(test.fail)のテストです' },
  flaky: { rule: 'testFlaky', text: '再実行でようやく合格したテストです' },
  skipped: { rule: 'testSkipped', text: 'テストが実行されていません' },
};

export function problemsOf(specs: Specification[]): SpecProblem[] {
  const problems = specs.flatMap((s) => s.problems);
  const seen = new Map<string, Criterion>();
  for (const c of specs.flatMap((s) => s.criteria)) {
    const first = seen.get(c.id);
    if (first) problems.push({ file: c.file, line: c.line, target: c.id, message: `番号が重複しています: ${c.id}(${first.file}:${first.line})` });
    else seen.set(c.id, c);
  }
  const files = new Map<string, string>();
  for (const spec of specs) {
    const file = spec.criteria[0]?.file ?? spec.problems[0]?.file;
    if (!spec.feature || !file) continue;
    const first = files.get(spec.feature);
    if (first) problems.push({ file, line: 1, target: spec.feature, message: `機能コードが重複しています: ${spec.feature}(${first})` });
    else files.set(spec.feature, file);
  }
  return problems;
}

/** 変更前後の仕様書を比べる。 */
export function judgeSpecification(
  before: Specification[],
  after: Specification[],
  /** テストコードに番号が現れるか、この変更でそのテストに触れたか。 */
  tested: (id: string) => { exists: boolean; touched: boolean },
  exempt: Exempt,
): GateResult {
  const detected: Finding[] = problemsOf(after).map((p) => ({ ...p, rule: 'specInvalid' }));
  const notices: Finding[] = [];
  const now = new Map(after.flatMap((s) => s.criteria).map((c) => [c.id, c]));
  const old = new Map(before.flatMap((s) => s.criteria).map((c) => [c.id, c]));

  for (const c of old.values()) {
    const next = now.get(c.id);
    const at = { file: next?.file ?? c.file, line: next?.line, target: c.id };
    if (!next) {
      detected.push({ ...at, rule: 'criterionRemoved', message: `受け入れ基準の行がなくなりました。消さずに「廃止」にしてください: ${c.id}` });
    } else if (c.level === '廃止' && next.level !== '廃止') {
      detected.push({ ...at, rule: 'criterionReused', message: `廃止した番号は使えません。新しい番号を付けてください: ${c.id}` });
    } else {
      if (next.level !== c.level) notices.push({ ...at, message: `区分が「${c.level}」から「${next.level}」に変わりました: ${c.id}` });
      if (next.text !== c.text && next.level !== '廃止') {
        const advice = tested(c.id).touched ? '' : '。対応するテストは変わっていません';
        notices.push({ ...at, message: `文言が変わりました${advice}: ${c.id}` });
      }
    }
  }
  for (const c of now.values()) {
    if (!old.has(c.id) && c.level === '必須' && !tested(c.id).exists) {
      notices.push({ file: c.file, line: c.line, target: c.id, message: `新しい受け入れ基準に対応する E2E テストがまだありません: ${c.id}` });
    }
  }
  const result = settle({ id: 'specification', project: WHOLE, threshold: 0 }, detected, exempt, (count) => `仕様書の問題が ${count} 件`);
  return { ...result, notices };
}

export function judgeRequirements(
  specs: Specification[],
  tests: E2eTest[],
  min: number,
  /** テストの本文に検証が見当たらない。 */
  isEmpty: (test: E2eTest) => boolean,
  exempt: Exempt,
  /** 必須の基準ごとに求める証跡。 */
  evidence: EvidenceKind[] = [],
): { gate: GateResult; confirmations: Confirmation[] } {
  const criteria = specs.flatMap((s) => s.criteria);
  const confirmations: Confirmation[] = [];
  const active = new Map(criteria.filter((c) => c.level !== '廃止').map((c) => [c.id, c]));
  const retired = new Set(criteria.filter((c) => c.level === '廃止').map((c) => c.id));
  const notices: Finding[] = [];
  const integrity: Finding[] = problemsOf(specs).map((p) => ({ ...p, rule: 'specInvalid' }));

  for (const test of tests) {
    const ids = test.tags.filter((t) => t.toUpperCase().startsWith('AC-'));
    const at = { file: test.file, line: test.line };
    for (const id of ids.filter((i) => !active.has(i))) {
      if (retired.has(id)) notices.push({ ...at, message: `廃止した受け入れ基準のテストが残っています: ${id}` });
      else {
        const why = CRITERION_ID.test(id) ? '仕様書にない番号' : '書式の違う番号';
        integrity.push({ ...at, rule: 'unknownCriterion', target: id, message: `${why}がテストに書かれています: ${id}` });
      }
    }
    if (ids.length > 0 && isEmpty(test)) notices.push({ ...at, message: `テストの本文に検証が見当たりません: ${test.title}` });
  }

  const unmet: Finding[] = [];
  const count = { 必須: [0, 0], 任意: [0, 0] };
  for (const c of active.values()) {
    const level = c.level as '必須' | '任意';
    count[level][1]!++;
    const own = tests.filter((t) => t.tags.includes(c.id));
    const bad = own.find((t) => t.outcome !== 'passed');
    const lacking = level === '必須' && own.length > 0 && !bad
      ? evidence.filter((kind) => !own.some((t) => t.attachments.some((a) => a.kind === kind))) : [];
    const confirmed = own.length > 0 && !bad && lacking.length === 0;
    confirmations.push({ criterion: c, confirmed, tests: own });
    if (confirmed) {
      count[level][0]!++;
      continue;
    }
    const { rule, text } = lacking.length > 0
      ? { rule: 'evidenceMissing', text: `証跡がありません(${lacking.map((k) => EVIDENCE_NAME[k]).join('、')})` }
      : bad ? REASON[bad.outcome as Exclude<Outcome, 'passed'>] : { rule: 'untested', text: '対応する E2E テストがありません' };
    const where = bad ? `(${bad.file}:${bad.line})` : '';
    const finding = { file: c.file, line: c.line, rule, target: c.id, message: `${c.id} ${c.text}: ${text}${where}` };
    if (level === '必須') unmet.push(finding);
    else notices.push({ ...finding, message: `任意の基準 ${finding.message}` });
  }

  const split = partition('requirements', WHOLE, unmet, exempt);
  const invalid = partition('requirements', WHOLE, integrity, exempt);
  const met = count.必須[0]!;
  const total = count.必須[1]! - split.exempted.length;
  const ratio = total === 0 ? 100 : (met / total) * 100;
  const exempted = [...split.exempted, ...invalid.exempted];
  const gate: GateResult = {
    id: 'requirements',
    project: WHOLE,
    status: ratio >= min && invalid.findings.length === 0 ? 'pass' : 'fail',
    value: Math.floor(ratio * 10) / 10,
    threshold: min,
    covered: met,
    total,
    reason:
      `必須の受け入れ基準 ${total} 件のうち ${met} 件を確認(基準 ${min}% 以上)、任意は ${count.任意[1]} 件のうち ${count.任意[0]} 件` +
      (invalid.findings.length > 0 ? `、番号や書式の問題が ${invalid.findings.length} 件` : '') +
      (exempted.length > 0 ? `、承認済みの例外が ${exempted.length} 件` : ''),
    findings: [...split.findings, ...invalid.findings],
    exempted,
    notices,
  };
  return { gate, confirmations };
}
