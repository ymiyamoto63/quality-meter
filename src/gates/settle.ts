import type { Exempt } from '../exceptions.js';
import type { Finding, GateResult } from '../types.js';

/** 承認済みの例外を除いた件数で合否を決める。除いた分も、見えるように結果へ残す。 */
export function settle(
  common: Pick<GateResult, 'project' | 'threshold'> & { id: Exclude<GateResult['id'], 'branchCoverage'> },
  detected: Finding[],
  exempt: Exempt,
  reason: (count: number) => string,
): GateResult {
  const findings: Finding[] = [];
  const exempted: Finding[] = [];
  for (const finding of detected) {
    const approved = exempt(common.id, common.project, finding);
    if (approved) exempted.push({ ...finding, message: `${finding.message}(例外の理由: ${approved.reason})` });
    else findings.push(finding);
  }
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
