import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import picomatch from 'picomatch';
import { parseJacoco } from './collectors/jacoco.js';
import { parseVitest } from './collectors/vitest.js';
import { CONFIG_FILE, parseConfig, type Config, type CoverageReport, type ProjectConfig } from './config.js';
import { judgeBranchCoverage } from './gates/branchCoverage.js';
import { Git } from './git.js';
import { UsageError, type ChangedLines, type CheckResult, type CoverageByFile, type GateResult } from './types.js';

const SOURCE = { 'jacoco-xml': /\.java$/, 'vitest-json': /(?<!\.d)\.(ts|tsx|js|jsx|mts|mjs|vue)$/ };
const ANY_SOURCE = /\.(java|ts|tsx|js|jsx|mts|mjs|vue)$/;

export function check(cwd: string, baseRef: string): CheckResult {
  const git = new Git(cwd);
  const base = git.mergeBase(baseRef);
  const warnings: string[] = [];
  const { config, source } = loadConfig(git, base, warnings);

  const excluded = matcher(config.exclude);
  const changed = new Map([...git.changedLines(base)].filter(([file, lines]) => lines.size > 0 && !excluded(file)));
  warnUnowned(changed, config, warnings);

  const gates = config.projects.map((p) => measure(git.root, p, config.branchCoverageMin, changed));
  const failed = gates.some((g) => g.status === 'fail' || g.status === 'not_measured');
  return { verdict: failed ? 'fail' : 'pass', base, head: git.head(), configSource: source, warnings, gates };
}

function loadConfig(git: Git, base: string, warnings: string[]): { config: Config; source: CheckResult['configSource'] } {
  const current = path.join(git.root, CONFIG_FILE);
  const now = existsSync(current) ? readFileSync(current, 'utf8') : undefined;
  const before = git.fileAt(base, CONFIG_FILE);
  if (before !== undefined) {
    if (now !== before) warnings.push(`${CONFIG_FILE} が変更されています。この判定には変更前の設定を使いました`);
    return { config: parseConfig(before), source: 'base' };
  }
  if (now === undefined) throw new UsageError(`${CONFIG_FILE} がありません`);
  warnings.push(`変更前に ${CONFIG_FILE} がないため、作業中の設定を使いました`);
  return { config: parseConfig(now), source: 'working-tree' };
}

function measure(root: string, project: ProjectConfig, threshold: number, changed: ChangedLines): GateResult {
  const isTest = matcher(project.tests.map((t) => path.posix.join(project.root, t)));
  const patterns = project.coverage.map((c) => SOURCE[c.format]);
  const sources = new Map(
    [...changed].filter(
      ([file]) => isInside(file, project.root) && patterns.some((p) => p.test(file)) && !isTest(file),
    ),
  );
  const gate = { id: 'branchCoverage' as const, project: project.name, threshold };
  if (sources.size === 0) {
    return { ...gate, status: 'not_applicable', reason: '対象のソースに変更がありません', findings: [] };
  }

  const coverage: CoverageByFile = new Map();
  const newest = Math.max(...[...sources.keys()].map((f) => statSync(path.join(root, f)).mtimeMs));
  for (const report of project.coverage) {
    const problem = readReport(root, project, report, newest, coverage);
    if (problem) return { ...gate, status: 'not_measured', reason: problem, findings: [] };
  }

  const missing = [...sources.keys()].filter(
    (f) => !coverage.has(f) && mustBeReported(f, readFileSync(path.join(root, f), 'utf8')),
  );
  if (missing.length > 0) {
    return {
      ...gate,
      status: 'not_measured',
      reason: '変更したファイルがカバレッジのレポートにありません(Vitest では coverage.include の設定を確認してください)',
      findings: missing.map((file) => ({ file, message: 'レポートに含まれていません' })),
    };
  }
  return judgeBranchCoverage(project.name, threshold, sources, coverage);
}

/** 読めなければ理由を返す。 */
function readReport(
  root: string, project: ProjectConfig, report: CoverageReport, newestSource: number, into: CoverageByFile,
): string | undefined {
  const relative = path.posix.join(project.root, report.path);
  const file = path.join(root, relative);
  if (!existsSync(file)) return `レポートがありません: ${relative}`;
  if (statSync(file).mtimeMs < newestSource) return `レポートがソースの変更より古いため使えません: ${relative}`;
  try {
    const text = readFileSync(file, 'utf8');
    const parsed =
      report.format === 'jacoco-xml'
        ? parseJacoco(text, (p) => resolveJava(root, project, report, p))
        : parseVitest(text, (p) => toPosix(path.relative(realpathSync(root), p)));
    for (const [f, branches] of parsed) into.set(f, branches);
    return undefined;
  } catch (e) {
    return `レポートを読めません: ${relative}(${(e as Error).message})`;
  }
}

function resolveJava(root: string, project: ProjectConfig, report: CoverageReport, sourcePath: string): string {
  const candidates = report.sourceRoots.map((r) => path.posix.join(project.root, r, sourcePath));
  return candidates.find((c) => existsSync(path.join(root, c))) ?? candidates[0] ?? sourcePath;
}

/**
 * Java のインターフェースなど、実行する命令がないファイルは JaCoCo のレポートに現れない。
 * 分岐らしい記述があるのに現れない Java ファイルだけを、測定漏れとして扱う。
 * フロントエンドは coverage.include を設定すれば型だけのファイルも現れるため、常に測定漏れとする。
 */
function mustBeReported(file: string, text: string): boolean {
  if (!file.endsWith('.java')) return true;
  const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  // 最後の選択肢は三項演算子。ワイルドカード(List<?>)は除く
  return /\b(if|for|while|switch|catch)\s*\(|&&|\|\||\?(?!\s*(?:>|,|extends\b|super\b))/.test(code);
}

function warnUnowned(changed: ChangedLines, config: Config, warnings: string[]): void {
  const files = [...changed.keys()].filter(
    (f) => ANY_SOURCE.test(f) && !config.projects.some((p) => isInside(f, p.root)),
  );
  if (files.length > 0) warnings.push(`どのプロジェクトにも属さないため測定していません: ${files.join(', ')}`);
}

function matcher(patterns: string[]): (file: string) => boolean {
  return patterns.length === 0 ? () => false : picomatch(patterns, { dot: true });
}

function isInside(file: string, root: string): boolean {
  const normalized = path.posix.normalize(root).replace(/\/$/, '');
  return normalized === '.' || file.startsWith(`${normalized}/`);
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}
