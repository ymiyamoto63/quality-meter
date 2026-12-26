import type { BaselineEntry } from '../baseline.js';
import type { Exempt } from '../exceptions.js';
import type { GateResult } from '../types.js';
import { settle } from './settle.js';

/** 静的解析の指摘か、アーキテクチャ規則の違反。 */
export interface Issue {
  rule: string;
  file: string;
  line?: number;
  /** 同じ指摘かを見分けるための内容。行番号のように、変更でずれる情報は含めない。 */
  snippet: string;
  message: string;
}

const NOUN = { staticAnalysis: '指摘', architecture: '違反' };

/** @param original 改名後の名前を改名前に直す。ファイルの改名で既存の指摘を新規と数えないため。 */
export function judgeNewIssues(
  id: 'staticAnalysis' | 'architecture',
  project: string,
  maxNew: number,
  issues: Issue[],
  baseline: BaselineEntry[],
  original: (issue: Issue) => Pick<Issue, 'file' | 'snippet'>,
  exempt: Exempt,
): GateResult {
  const known = new Map(baseline.map((e) => [key(e.rule, e.file, e.snippet), e.count]));
  const added = issues.filter((issue) => {
    const { file, snippet } = original(issue);
    const k = key(issue.rule, file, snippet);
    const rest = known.get(k) ?? 0;
    known.set(k, rest - 1);
    return rest <= 0;
  });
  const existing = issues.length - added.length;
  return settle(
    { id, project, threshold: maxNew },
    added.map((i) => ({ file: i.file, line: i.line, rule: i.rule, target: i.snippet, message: `${i.rule}: ${i.message}` })),
    exempt,
    (count) => `新規の${NOUN[id]}が ${count} 件(基準 ${maxNew} 件以下)、既存の${NOUN[id]}が ${existing} 件`,
  );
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
