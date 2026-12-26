import { existsSync, globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { measureFunctions } from '../collectors/complexity.js';
import { parseJscpd } from '../collectors/jscpd.js';
import { parseRuns } from '../collectors/testRuns.js';
import { CONFIG_FILE, parseConfig, type ProjectConfig, type TrendsConfig } from '../config.js';
import { fromAbsolute, isInside, matcher, NotMeasured, testMatcher } from '../context.js';
import { Git } from '../git.js';
import { UsageError } from '../types.js';
import { countDeployments, type Deployment } from './deployments.js';
import type { Structure, TestStability, TrendRecord } from './history.js';

const SOURCE = /\.(java|vue|[cm]?[jt]sx?)$/;
/** SlopCodeBench の侵食度(arXiv 2603.24755)と同じ境目。 */
const COMPLEX = 10;
const HOTSPOTS = 3;

export function trendsConfig(git: Git): { trends: TrendsConfig; projects: ProjectConfig[]; exclude: string[] } {
  const file = path.join(git.root, CONFIG_FILE);
  if (!existsSync(file)) throw new UsageError(`${CONFIG_FILE} がありません`);
  const { trends, projects, exclude } = parseConfig(readFileSync(file, 'utf8'));
  if (!trends) throw new UsageError('trends が設定されていません');
  return { trends, projects, exclude };
}

/** いまのコミットを測る。測れなかった指標は problems に理由を入れ、記録には残さない。 */
export function measureTrends(cwd: string, at: Date): { record: TrendRecord; problems: string[] } {
  const git = new Git(cwd);
  const { trends, projects, exclude } = trendsConfig(git);
  const problems: string[] = [];
  const attempt = <T>(measure: () => T): T | undefined => {
    try {
      return measure();
    } catch (e) {
      if (!(e instanceof NotMeasured)) throw e;
      problems.push(e.message);
      return undefined;
    }
  };
  const { duplication, repeatedTests, deployments } = trends;
  const duplicated = duplication && attempt(() => readDuplicates(git.root, duplication.path));
  const tests = repeatedTests.length === 0 ? undefined : attempt(() => measureStability(git.root, repeatedTests));
  const counts = deployments && attempt(() => countDeployments(read(git.root, deployments.path, parseDeployments), at));
  const excluded = matcher(exclude);
  const files = git.files().filter((f) => SOURCE.test(f) && !excluded(f));
  const structure = Object.fromEntries(projects.map((p) => {
    const isTest = testMatcher(p);
    return [p.name, measureStructure(git.root, files.filter((f) => isInside(f, p.root) && !isTest(f)), duplicated)];
  }));
  return {
    record: { version: 1, at: at.toISOString(), commit: git.head(), structure, ...(tests && { tests }), ...(counts && { deployments: counts }) },
    problems,
  };
}

function measureStructure(root: string, files: string[], duplicated: Map<string, Set<number>> | undefined): Structure {
  let lines = 0;
  let copied = 0;
  const functions: { file: string; line: number; name: string; complexity: number; mass: number }[] = [];
  for (const file of files) {
    const text = readFileSync(path.join(root, file), 'utf8');
    const copies = duplicated?.get(file);
    text.split('\n').forEach((line, i) => {
      // 並びが同じになって当然の import は、重複とも行数とも数えない
      if (line.trim() === '' || /^\s*(import|package)\b/.test(line)) return;
      lines++;
      if (copies?.has(i + 1)) copied++;
    });
    for (const f of measureFunctions(file, text)) {
      functions.push({ file, line: f.line, name: f.name, complexity: f.complexity, mass: f.complexity * Math.sqrt(f.lines) });
    }
  }
  const complex = functions.filter((f) => f.complexity > COMPLEX).sort((a, b) => b.mass - a.mass);
  const sum = (list: { mass: number }[]) => Math.round(list.reduce((total, f) => total + f.mass, 0) * 10) / 10;
  return {
    lines, ...(duplicated && { duplicated: copied }),
    mass: sum(functions), complexMass: sum(complex), functions: functions.length, complexFunctions: complex.length,
    hotspots: complex.slice(0, HOTSPOTS).map(({ mass, ...f }) => f),
  };
}

function readDuplicates(root: string, report: string): Map<string, Set<number>> {
  const found = read(root, report, parseJscpd);
  return new Map([...found].map(([file, lines]) => [path.isAbsolute(file) ? fromAbsolute(root, file) : path.posix.normalize(file), lines]));
}

function measureStability(root: string, reports: TrendsConfig['repeatedTests']): TestStability {
  const results = new Map<string, boolean[]>();
  for (const { format, path: pattern } of reports) {
    const files = globSync(pattern, { cwd: root }).sort();
    if (files.length === 0) throw new NotMeasured(`繰り返したテストのレポートがありません: ${pattern}`);
    for (const file of files) {
      for (const { name, passed } of read(root, file, parseRuns[format])) results.set(name, [...(results.get(name) ?? []), ...passed]);
    }
  }
  const repeated = [...results].filter(([, passed]) => passed.length > 1);
  if (repeated.length === 0) throw new NotMeasured('同じテストを 2 回以上実行した結果がないため、結果が安定しているかを測れません');
  const names = repeated.filter(([, passed]) => new Set(passed).size > 1).map(([name]) => name);
  return { total: repeated.length, unstable: names.length, runs: Math.max(...repeated.map(([, p]) => p.length)), names };
}

function parseDeployments(json: string): Deployment[] {
  const found = JSON.parse(json) as Deployment[];
  if (!Array.isArray(found) || found.some((d) => Number.isNaN(Date.parse(d.at)) || typeof d.failed !== 'boolean')) throw new Error('形が違います');
  return found;
}

function read<T>(root: string, file: string, parse: (text: string) => T): T {
  const full = path.join(root, file);
  if (!existsSync(full)) throw new NotMeasured(`レポートがありません: ${file}`);
  try {
    return parse(readFileSync(full, 'utf8'));
  } catch (e) {
    throw new NotMeasured(`レポートを読めません: ${file}(${(e as Error).message})`);
  }
}
