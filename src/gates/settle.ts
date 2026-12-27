import type { Exempt } from '../exceptions.js';
import type { Finding, GateResult } from '../types.js';

/** 承認済みの例外を除いた件数で合否を決める。除いた分も、見えるように結果へ残す。 */
export function settle(
  common: Pick<GateResult, 'project' | 'threshold'> & { id: Exclude<GateResult['id'], 'branchCoverage' | 'requirements' | 'mutationScore'> },
  detected: Finding[],
  exempt: Exempt,
  reason: (count: number) => string,
): GateResult {
  const { findings, exempted } = partition(common.id, common.project, detected, exempt);
  const count = findings.length;
  return {
    ...common,
    status: count <= common.threshold ? 'pass' : 'fail',
    value: count,
    reason: reason(count) + (exempted.length > 0 ? `、承認済みの例外が ${exempted.length} 件` : ''),
    findings,
    exempted,
  };
}

export function partition(
  gate: GateResult['id'], project: string, detected: Finding[], exempt: Exempt,
): { findings: Finding[]; exempted: Finding[] } {
  const findings: Finding[] = [];
  const exempted: Finding[] = [];
  for (const finding of detected) {
    const approved = exempt(gate, project, finding);
    if (approved) exempted.push({ ...finding, message: `${finding.message}(例外の理由: ${approved.reason}。${approved.approvedBy} が ${approved.approved} に承認、${approved.expires} まで)` });
    else findings.push(finding);
  }
  return { findings, exempted };
}
