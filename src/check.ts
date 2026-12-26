import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import picomatch from 'picomatch';
import { BASELINE_FILE, parseBaseline, type Baseline } from './baseline.js';
import { parseJacoco } from './collectors/jacoco.js';
import { parseSarif, type SarifFinding } from './collectors/sarif.js';
import { parseVitest } from './collectors/vitest.js';
import { CONFIG_FILE, parseConfig, type Config, type CoverageReport, type ProjectConfig } from './config.js';
import { judgeBranchCoverage } from './gates/branchCoverage.js';
import { atLeast, judgeStaticAnalysis, toBaseline, type Issue } from './gates/staticAnalysis.js';
import { Git } from './git.js';
import {
  UsageError, type Changes, type CheckResult, type CoverageByFile, type Finding, type GateResult,
} from './types.js';

const SOURCE = { 'jacoco-xml': /\.java$/, 'vitest-json': /(?<!\.d)\.(ts|tsx|js|jsx|mts|mjs|vue)$/ };
const ANY_SOURCE = /\.(java|ts|tsx|js|jsx|mts|mjs|vue)$/;

/** レポートを信頼できず、判定できない。 */
class NotMeasured extends Error {
  constructor(message: string, readonly findings: Finding[] = []) {
    super(message);
  }
}

interface Context {
  root: string;
  config: Config;
  changes: Changes;
  baseline: Baseline;
  excluded: (file: string) => boolean;
}

export function check(cwd: string, baseRef: string): CheckResult {
  const git = new Git(cwd);
  const base = git.mergeBase(baseRef);
  const warnings: string[] = [];

  const settings = readTrusted(git, base, CONFIG_FILE, warnings);
  if (settings.text === undefined) throw new UsageError(`${CONFIG_FILE} がありません`);
  const config = parseConfig(settings.text);
  const known = config.staticAnalysis ? readTrusted(git, base, BASELINE_FILE, warnings).text : undefined;

  const context: Context = {
    root: git.root,
    config,
    changes: git.changes(base),
    baseline: known === undefined ? {} : parseBaseline(known),
    excluded: matcher(config.exclude),
  };
  warnUnowned(context, warnings);

  const gates = config.projects.flatMap((p) => [
    guard('branchCoverage', p, config.branchCoverageMin, () => measureCoverage(context, p)),
    ...(config.staticAnalysis
      ? [guard('staticAnalysis', p, config.staticAnalysis.maxNew, () => measureStaticAnalysis(context, p))]
      : []),
  ]);
  const failed = gates.some((g) => g.status === 'fail' || g.status === 'not_measured');
  return { verdict: failed ? 'fail' : 'pass', base, head: git.head(), configSource: settings.source, warnings, gates };
}

/** いまある指摘をすべて既存として記録する内容を返す。 */
export function collectBaseline(cwd: string): Baseline {
  const { root } = new Git(cwd);
  const file = path.join(root, CONFIG_FILE);
  if (!existsSync(file)) throw new UsageError(`${CONFIG_FILE} がありません`);
  const config = parseConfig(readFileSync(file, 'utf8'));
  if (!config.staticAnalysis) throw new UsageError('gates.staticAnalysis が設定されていません');
  const excluded = matcher(config.exclude);
  try {
    return Object.fromEntries(
      config.projects.map((p) => [p.name, toBaseline(readIssues({ root, config, excluded }, p, 0))]),
    );
  } catch (e) {
    throw e instanceof NotMeasured ? new UsageError(e.message) : e;
  }
}

/** 変更自身が判定を緩めるのを防ぐため、変更前にあるファイルは必ず変更前の版を読む。 */
function readTrusted(
  git: Git, base: string, name: string, warnings: string[],
): { text?: string; source: CheckResult['configSource'] } {
  const file = path.join(git.root, name);
  const now = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  const before = git.fileAt(base, name);
  if (before !== undefined) {
    if (now !== before) warnings.push(`${name} が変更されています。この判定には変更前の版を使いました`);
    return { text: before, source: 'base' };
  }
  if (now !== undefined) warnings.push(`変更前に ${name} がないため、作業中の版を使いました`);
  return { text: now, source: 'working-tree' };
}

function guard(
  id: GateResult['id'], project: ProjectConfig, threshold: number, measure: () => GateResult | string,
): GateResult {
  const common = { id, project: project.name, threshold };
  try {
    const result = measure();
    return typeof result === 'string'
      ? { ...common, status: 'not_applicable', reason: result, findings: [] }
      : result;
  } catch (e) {
    if (!(e instanceof NotMeasured)) throw e;
    return { ...common, status: 'not_measured', reason: e.message, findings: e.findings };
  }
}

function measureCoverage({ root, config, changes, excluded }: Context, project: ProjectConfig): GateResult | string {
  const isTest = matcher(project.tests.map((t) => path.posix.join(project.root, t)));
  const patterns = project.coverage.map((c) => SOURCE[c.format]);
  const sources = new Map(
    [...changes.lines].filter(
      ([file, lines]) =>
        lines.size > 0 && !excluded(file) && isInside(file, project.root) &&
        patterns.some((p) => p.test(file)) && !isTest(file),
    ),
  );
  if (sources.size === 0) return '対象のソースに変更がありません';

  const newest = newestChange(root, sources.keys());
  const coverage: CoverageByFile = new Map();
  for (const report of project.coverage) {
    const parsed = readReport(root, project, report.path, newest, (text) => parseCoverage(root, project, report, text));
    for (const [file, branches] of parsed) coverage.set(file, branches);
  }

  const missing = [...sources.keys()].filter(
    (f) => !coverage.has(f) && mustBeReported(f, readFileSync(path.join(root, f), 'utf8')),
  );
  if (missing.length > 0) {
    throw new NotMeasured(
      '変更したファイルがカバレッジのレポートにありません(Vitest では coverage.include の設定を確認してください)',
      missing.map((file) => ({ file, message: 'レポートに含まれていません' })),
    );
  }
  return judgeBranchCoverage(project.name, config.branchCoverageMin, sources, coverage);
}

function parseCoverage(root: string, project: ProjectConfig, report: CoverageReport, text: string): CoverageByFile {
  return report.format === 'jacoco-xml'
    ? parseJacoco(text, (p) => resolveInProject(root, project, p))
    : parseVitest(text, (p) => fromAbsolute(root, p));
}

function measureStaticAnalysis(context: Context, project: ProjectConfig): GateResult | string {
  const { root, config, changes, excluded, baseline } = context;
  // 行やファイルの削除でも指摘は増えうるため、追加行の有無では絞らない
  const touched = [...changes.touched].filter(
    (f) => isInside(f, project.root) && !excluded(f) && f !== CONFIG_FILE && f !== BASELINE_FILE,
  );
  if (touched.length === 0) return 'プロジェクトに変更がありません';
  const issues = readIssues(context, project, newestChange(root, touched));
  return judgeStaticAnalysis(
    project.name, config.staticAnalysis!.maxNew, issues, baseline[project.name] ?? [],
    (file) => changes.renamedFrom.get(file) ?? file,
  );
}

function readIssues(
  { root, config, excluded }: Pick<Context, 'root' | 'config' | 'excluded'>, project: ProjectConfig, newest: number,
): Issue[] {
  const lines = new Map<string, string[]>();
  const lineOf = (file: string, line: number | undefined): string => {
    if (line === undefined) return '';
    if (!lines.has(file)) {
      const full = path.join(root, file);
      lines.set(file, existsSync(full) && statSync(full).isFile() ? readFileSync(full, 'utf8').split('\n') : []);
    }
    return (lines.get(file)![line - 1] ?? '').trim().replace(/\s+/g, ' ');
  };
  return project.sarif
    .flatMap((report) => readReport(root, project, report, newest, parseSarif))
    .filter((f) => atLeast(f.severity, config.staticAnalysis!.severity))
    .map((f): Issue => {
      const file = resolveUri(root, project, f);
      return { ...f, rule: `${f.tool}/${f.rule}`, file, snippet: lineOf(file, f.line) };
    })
    .filter((i) => !excluded(i.file));
}

function readReport<T>(
  root: string, project: ProjectConfig, report: string, newestSource: number, read: (text: string) => T,
): T {
  const relative = path.posix.join(project.root, report);
  const file = path.join(root, relative);
  if (!existsSync(file)) throw new NotMeasured(`レポートがありません: ${relative}`);
  if (statSync(file).mtimeMs < newestSource) {
    throw new NotMeasured(`レポートがソースの変更より古いため使えません: ${relative}`);
  }
  try {
    return read(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new NotMeasured(`レポートを読めません: ${relative}(${(e as Error).message})`);
  }
}

function newestChange(root: string, files: Iterable<string>): number {
  const existing = [...files].map((f) => path.join(root, f)).filter((f) => existsSync(f));
  return Math.max(0, ...existing.map((f) => statSync(f).mtimeMs));
}

function resolveUri(root: string, project: ProjectConfig, { uri }: SarifFinding): string {
  if (uri === undefined) return project.root;
  if (uri.startsWith('file:')) return fromAbsolute(root, fileURLToPath(uri));
  const file = decodeURIComponent(uri);
  return path.isAbsolute(file) ? fromAbsolute(root, file) : resolveInProject(root, project, file);
}

/** ツールによって、プロジェクトのルート、ソースの置き場所、リポジトリのルートのどれを起点にするかが違う。 */
function resolveInProject(root: string, project: ProjectConfig, file: string): string {
  const candidates = [
    path.posix.join(project.root, file),
    ...project.sourceRoots.map((r) => path.posix.join(project.root, r, file)),
    path.posix.normalize(file),
  ];
  return candidates.find((c) => existsSync(path.join(root, c))) ?? candidates[0]!;
}

function fromAbsolute(root: string, file: string): string {
  return path.relative(realpathSync(root), file).split(path.sep).join('/');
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

function warnUnowned({ config, changes, excluded }: Context, warnings: string[]): void {
  const files = [...changes.lines.keys()].filter(
    (f) => ANY_SOURCE.test(f) && !excluded(f) && !config.projects.some((p) => isInside(f, p.root)),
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
