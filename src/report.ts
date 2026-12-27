import { stringify } from 'yaml';
import { EXCEPTION_GATES } from './exceptions.js';
import type { CheckResult, Finding, GateResult, GateStatus } from './types.js';

export const NAME: Record<GateResult['id'], string> = {
  branchCoverage: 'ブランチカバレッジ',
  mutationScore: 'ミューテーションスコア',
  staticAnalysis: '静的解析',
  architecture: 'アーキテクチャ規則',
  testWeakening: 'テスト弱体化',
  specification: '仕様書の整合',
  requirements: '要件充足率',
};

export const PERCENT: GateResult['id'][] = ['branchCoverage', 'mutationScore', 'requirements'];

const LABEL: Record<GateStatus, string> = {
  pass: '合格',
  fail: '不合格',
  not_applicable: '対象なし',
  not_measured: '測定不能(不合格)',
};

export function toMarkdown(result: CheckResult): string {
  const out = [`## 品質判定: ${result.verdict === 'pass' ? '合格' : '不合格'}`, ''];
  for (const w of result.warnings) out.push(`> ⚠️ ${w}`, '');
  out.push('| 指標 | プロジェクト | 判定 | 値 | 理由 |', '| --- | --- | --- | --- | --- |');
  for (const g of result.gates) {
    const value = g.value === undefined ? '-' : `${g.value}${PERCENT.includes(g.id) ? '%' : ' 件'}`;
    out.push(`| ${NAME[g.id]} | ${g.project} | ${LABEL[g.status]} | ${value} | ${g.reason} |`);
  }
  const notices = result.gates.flatMap((g) => g.notices ?? []);
  section(out, '⚠️ 期待値が変わったテスト: 仕様の変更に合わせたものかを、人が確認してください(合否には数えません)', notices.filter(isExpectation));
  section(out, '該当箇所', result.gates.flatMap((g) => g.findings));
  request(out, result.gates);
  section(out, '承認済みの例外', result.gates.flatMap((g) => g.exempted ?? []));
  section(out, '確認してほしい変更(合否には数えません)', notices.filter((f) => !isExpectation(f)));
  return `${out.join('\n')}\n`;
}

/** 正当な理由がある指摘を、例外として申請するための書き出し。理由、期限、承認の記録は人が決める。 */
function request(out: string[], gates: GateResult[]): void {
  const entries = gates
    .filter((g) => g.status === 'fail' && (EXCEPTION_GATES as readonly string[]).includes(g.id))
    .flatMap((g) => g.findings.filter((f) => f.rule !== undefined).map((f) => ({
      gate: g.id, project: g.project, rule: f.rule, file: f.file, ...(f.target !== undefined && { target: f.target }),
      reason: '(理由)', expires: '(期限。2027-01-31 の形)',
    })));
  if (entries.length === 0) return;
  const yaml = stringify(entries, { lineWidth: 0 }).trimEnd();
  const fence = '`'.repeat(Math.max(3, ...[...yaml.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  out.push('', '<details><summary>正当な理由がある指摘を、例外として申請するときの書き方</summary>', '',
    '`quality-meter-exceptions.yml` の `exceptions` に、通したいものだけを書きます。人が承認したら `approvedBy` と `approved` を足し、この変更より先に取り込みます。', '',
    `${fence}yaml`, yaml, fence, '', '</details>');
}

/** 期待値の書き換えは、正しいかどうかを機械で決められないため、ほかの変更と分けて目立たせる。 */
export function isExpectation(finding: Finding): boolean {
  return finding.rule === 'expectationChanged';
}

function section(out: string[], title: string, findings: Finding[]): void {
  if (findings.length === 0) return;
  out.push('', `### ${title}`, '');
  for (const f of findings) out.push(`- \`${f.file}${f.line ? `:${f.line}` : ''}\` ${f.message}`);
}
