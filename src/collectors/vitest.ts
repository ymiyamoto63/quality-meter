import type { Branch, CoverageByFile, Step } from '../types.js';

interface Position { line?: number; column?: number | null }
interface Location { start?: Position; end?: Position }
interface Report {
  path: string;
  branchMap: Record<string, { loc: Location; locations: Location[] }>;
  b: Record<string, number[]>;
  statementMap?: Record<string, Location>;
  s?: Record<string, number>;
}

/**
 * Vitest の coverage-final.json(istanbul 形式。provider が v8 でも同じ)を読む。
 * @param resolve レポートにある絶対パスを、リポジトリ内のパスに変える。
 */
export function parseVitest(json: string, resolve: (absolutePath: string) => string): CoverageByFile {
  const report = JSON.parse(json) as Record<string, Report>;
  const result: CoverageByFile = new Map();
  for (const file of Object.values(report)) {
    if (!file?.path || !file.branchMap || !file.b) throw new Error('coverage-final.json の形ではありません');
    const branches = Object.entries(file.branchMap).flatMap(([id, branch]): Branch[] => {
      const counts = file.b[id];
      if (!counts) throw new Error(`分岐 ${id} の実行回数がありません: ${file.path}`);
      return counts.map((count, i) => ({
        // else のない if では、行き先の位置が空になる
        lines: [branch.loc.start?.line, branch.locations[i]?.start?.line].filter((l) => l !== undefined),
        covered: count > 0,
      }));
    });
    result.set(resolve(file.path), { branches, steps: stepsOf(file) });
  }
  return result;
}

/** ほかの文を含まない文は、途中の行の変更も対象にする。含む文は、始まりの行だけを見る。 */
function stepsOf({ statementMap = {}, s = {}, path }: Report): Step[] {
  const statements = Object.entries(statementMap).flatMap(([id, { start, end }]) => {
    if (s[id] === undefined) throw new Error(`文 ${id} の実行回数がありません: ${path}`);
    return start?.line === undefined ? [] : [{ from: start.line, to: end?.line ?? start.line, covered: s[id] > 0 }];
  });
  const starts = [...new Set(statements.map((st) => st.from))].sort((a, b) => a - b);
  return starts.map((line, i) => {
    const here = statements.filter((st) => st.from === line);
    const to = Math.max(...here.map((st) => st.to));
    const isLeaf = (starts[i + 1] ?? Infinity) > to;
    return {
      lines: isLeaf ? Array.from({ length: to - line + 1 }, (_, n) => line + n) : [line],
      covered: here.every((st) => st.covered),
    };
  });
}
