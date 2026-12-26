import type { Branch, ChangedLines, CoverageByFile, Finding, GateResult } from '../types.js';

export function judgeBranchCoverage(
  project: string,
  threshold: number,
  changed: ChangedLines,
  coverage: CoverageByFile,
): GateResult {
  let covered = 0;
  let total = 0;
  const findings: Finding[] = [];

  for (const [file, lines] of changed) {
    const branches = (coverage.get(file) ?? []).filter((b) => b.lines.some((l) => lines.has(l)));
    total += branches.length;
    covered += branches.filter((b) => b.covered).length;
    for (const [line, count] of countMissed(branches)) {
      findings.push({ file, line, message: `未実行の分岐が ${count} 件あります` });
    }
  }

  const common = { id: 'branchCoverage' as const, project, threshold };
  if (total === 0) {
    return { ...common, status: 'not_applicable', reason: '変更行に分岐がありません', findings: [] };
  }
  const ratio = (covered / total) * 100;
  const pass = ratio >= threshold;
  return {
    ...common,
    status: pass ? 'pass' : 'fail',
    // 79.96% を 80.0% と見せて不合格にしないよう、四捨五入ではなく切り捨てる
    value: Math.floor(ratio * 10) / 10,
    covered,
    total,
    reason: `変更行の分岐 ${total} 件のうち ${covered} 件を実行(基準 ${threshold}% 以上)`,
    findings,
  };
}

function countMissed(branches: Branch[]): [number, number][] {
  const byLine = new Map<number, number>();
  for (const b of branches) {
    if (!b.covered) byLine.set(b.lines[0]!, (byLine.get(b.lines[0]!) ?? 0) + 1);
  }
  return [...byLine].sort(([a], [b]) => a - b);
}
