import type { CheckResult, GateResult, GateStatus } from './types.js';

const NAME: Record<GateResult['id'], string> = { branchCoverage: 'ブランチカバレッジ', staticAnalysis: '静的解析' };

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
    const value = g.value === undefined ? '-' : `${g.value}${g.id === 'branchCoverage' ? '%' : ' 件'}`;
    out.push(`| ${NAME[g.id]} | ${g.project} | ${LABEL[g.status]} | ${value} | ${g.reason} |`);
  }
  const findings = result.gates.flatMap((g) => g.findings);
  if (findings.length > 0) {
    out.push('', '### 該当箇所', '');
    for (const f of findings) out.push(`- \`${f.file}${f.line ? `:${f.line}` : ''}\` ${f.message}`);
  }
  return `${out.join('\n')}\n`;
}
