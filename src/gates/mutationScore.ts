import type { Mutant } from '../collectors/mutation.js';
import type { Exempt } from '../exceptions.js';
import type { ChangedLines, Finding, GateResult } from '../types.js';
import { partition } from './settle.js';

/** 変更行にある変異だけで判定する。重要ロジックは、ほかの箇所に埋もれないよう別に計算する。 */
export function judgeMutationScore(
  project: string,
  limits: { min: number; criticalMin: number },
  changed: ChangedLines,
  mutants: Map<string, Mutant[]>,
  isCritical: (file: string) => boolean,
  textOf: (file: string, line: number) => string,
  exempt: Exempt,
): GateResult {
  const undetected: Finding[] = [];
  const total = { normal: 0, critical: 0 };
  for (const [file, lines] of changed) {
    // 行をまたぐ変異は、始まりの行で見る。関数全体を消す変異まで、中の1行の変更で数えないため
    const own = (mutants.get(file) ?? []).filter((m) => lines.has(m.line));
    total[isCritical(file) ? 'critical' : 'normal'] += own.length;
    for (const m of own.filter((o) => o.outcome !== 'detected')) {
      const reason = m.outcome === 'survived' ? 'テストが変異を見逃しました' : 'テストが実行していない行です';
      undetected.push({
        file, line: m.line, rule: m.rule, target: `${textOf(file, m.line)} → ${m.change}`,
        message: `${reason}: ${m.rule}(${m.change || '削除'})`,
      });
    }
  }
  const { findings, exempted } = partition('mutationScore', project, undetected, exempt);
  for (const e of exempted) total[isCritical(e.file) ? 'critical' : 'normal']--;

  const common = { id: 'mutationScore' as const, project, threshold: limits.min, exempted };
  const all = total.normal + total.critical;
  if (all === 0) return { ...common, status: 'not_applicable', reason: '変更行に変異の候補がありません', findings: [] };

  const criticalMissed = findings.filter((f) => isCritical(f.file)).length;
  const score = percent(total.normal + total.critical - findings.length, all);
  const criticalScore = percent(total.critical - criticalMissed, total.critical);
  return {
    ...common,
    status: score >= limits.min && criticalScore >= limits.criticalMin ? 'pass' : 'fail',
    value: Math.floor(score * 10) / 10,
    covered: all - findings.length,
    total: all,
    ...(total.critical > 0 && {
      critical: {
        value: Math.floor(criticalScore * 10) / 10, threshold: limits.criticalMin,
        covered: total.critical - criticalMissed, total: total.critical,
      },
    }),
    reason:
      `変更行の変異 ${all} 件のうち ${all - findings.length} 件を検出(基準 ${limits.min}% 以上)` +
      (total.critical > 0
        ? `、重要ロジックは ${total.critical} 件のうち ${total.critical - criticalMissed} 件(基準 ${limits.criticalMin}% 以上)` : '') +
      (exempted.length > 0 ? `、承認済みの例外が ${exempted.length} 件` : ''),
    findings,
  };
}

function percent(part: number, whole: number): number {
  return whole === 0 ? 100 : (part / whole) * 100;
}
