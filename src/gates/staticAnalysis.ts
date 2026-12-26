import type { BaselineEntry } from '../baseline.js';
import type { Severity } from '../collectors/sarif.js';
import type { GateResult } from '../types.js';

export interface Issue {
  /** ツール名と規則の組。 */
  rule: string;
  file: string;
  line?: number;
  snippet: string;
  severity: Severity;
  message: string;
  suppressed: boolean;
}

const RANK: Record<Severity, number> = { note: 0, warning: 1, error: 2 };

export function atLeast(severity: Severity, min: Severity): boolean {
  return RANK[severity] >= RANK[min];
}

/** @param originalPath 変更後のパスを変更前のパスに直す。ファイルの改名で既存の指摘を新規と数えないため。 */
export function judgeStaticAnalysis(
  project: string,
  maxNew: number,
  issues: Issue[],
  baseline: BaselineEntry[],
  originalPath: (file: string) => string,
): GateResult {
  const known = new Map(baseline.map((e) => [key(e.rule, e.file, e.snippet), e.count]));
  const added = issues.filter((issue) => {
    const k = key(issue.rule, originalPath(issue.file), issue.snippet);
    const rest = known.get(k) ?? 0;
    known.set(k, rest - 1);
    return rest <= 0;
  });
  return {
    id: 'staticAnalysis',
    project,
    status: added.length <= maxNew ? 'pass' : 'fail',
    value: added.length,
    threshold: maxNew,
    reason: `新規の指摘が ${added.length} 件(基準 ${maxNew} 件以下)、既存の指摘が ${issues.length - added.length} 件`,
    findings: added.map((i) => ({
      file: i.file,
      line: i.line,
      message: `${i.rule}: ${i.message}${i.suppressed ? '(コメントで抑制されています)' : ''}`,
    })),
  };
}

export function toBaseline(issues: Issue[]): BaselineEntry[] {
  const entries = new Map<string, BaselineEntry>();
  for (const { rule, file, snippet } of issues) {
    const k = key(rule, file, snippet);
    const entry = entries.get(k) ?? { rule, file, snippet, count: 0 };
    entry.count++;
    entries.set(k, entry);
  }
  return [...entries].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, entry]) => entry);
}

function key(...parts: string[]): string {
  return JSON.stringify(parts);
}
