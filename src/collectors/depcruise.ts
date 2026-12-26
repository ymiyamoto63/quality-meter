import path from 'node:path';
import type { ArchitectureReport } from './junit.js';

interface Violation {
  from: string;
  to: string;
  rule: { name: string; severity: string };
  cycle?: { name: string }[];
  via?: { name: string }[];
}
interface Rule { name?: string }
interface Report {
  summary?: {
    violations?: Violation[];
    totalCruised?: number;
    ruleSetUsed?: { forbidden?: Rule[]; required?: Rule[]; allowed?: unknown[] };
  };
}

/** @param root 実行した場所(プロジェクトのルート)。レポートのパスはここからの相対パスになる。 */
export function parseDepcruise(json: string, root: string): ArchitectureReport {
  const summary = (JSON.parse(json) as Report).summary;
  if (!summary || !Array.isArray(summary.violations)) throw new Error('dependency-cruiser の JSON の形ではありません');
  if (!summary.totalCruised) throw new Error('解析したファイルがありません');
  const { forbidden = [], required = [], allowed = [] } = summary.ruleSetUsed ?? {};
  const rules = [...forbidden, ...required].map((r) => r.name ?? 'unnamed');
  if (allowed.length > 0) rules.push('not-in-allowed');

  const resolve = (file: string) => path.posix.normalize(path.posix.join(root, file));
  const issues = summary.violations
    // ignore は、dependency-cruiser 側の既知違反の記録で隠された違反。記録の書き換えで通らないよう数える
    .filter((v) => v.rule.severity === 'error' || v.rule.severity === 'ignore')
    .map((v) => {
      const members = v.cycle && rotate(v.cycle.map((c) => resolve(c.name)));
      const file = members?.[0] ?? resolve(v.from);
      const snippet = members ? [...members, members[0]].join(' → ') : `${file} → ${resolve(v.to)}`;
      return { rule: v.rule.name, file, snippet, message: snippet };
    });
  return { rules, issues };
}

/** 同じ循環でも、どのファイルから報告されるかは変わりうるため、並びの先頭をそろえる。 */
function rotate(cycle: string[]): string[] {
  const first = cycle.indexOf([...cycle].sort()[0]!);
  return [...cycle.slice(first), ...cycle.slice(0, first)];
}
