import type { Branch, CoverageByFile } from '../types.js';

interface Location { start?: { line?: number } }
interface FileCoverage {
  path: string;
  branchMap: Record<string, { loc: Location; locations: Location[] }>;
  b: Record<string, number[]>;
}

/**
 * Vitest の coverage-final.json(istanbul 形式。provider が v8 でも同じ)を読む。
 * @param resolve レポートにある絶対パスを、リポジトリ内のパスに変える。
 */
export function parseVitest(json: string, resolve: (absolutePath: string) => string): CoverageByFile {
  const report = JSON.parse(json) as Record<string, FileCoverage>;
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
    result.set(resolve(file.path), branches);
  }
  return result;
}
