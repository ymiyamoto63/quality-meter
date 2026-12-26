import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import picomatch from 'picomatch';
import { BASELINE_FILE, parseBaseline, type Baseline } from './baseline.js';
import { parseDepcruise } from './collectors/depcruise.js';
import { parseJacoco } from './collectors/jacoco.js';
import { parseArchitectureTests } from './collectors/junit.js';
import { atLeast, parseSarif, type SarifFinding } from './collectors/sarif.js';
import { parseTestCode, TEST_CODE } from './collectors/testCode.js';
import { parseVitest } from './collectors/vitest.js';
import { CONFIG_FILE, parseConfig, type Config, type CoverageReport, type ProjectConfig } from './config.js';
import { EXCEPTIONS_FILE, exemptWith, isExpired, parseExceptions, type Exempt } from './exceptions.js';
import { judgeBranchCoverage } from './gates/branchCoverage.js';
import { judgeNewIssues, toBaseline, type Issue } from './gates/newIssues.js';
import { judgeTestWeakening, type Snapshot } from './gates/testWeakening.js';
import { Git } from './git.js';
import {
  UsageError, type Changes, type CheckResult, type CoverageByFile, type Finding, type GateResult,
} from './types.js';

const SOURCE = { 'jacoco-xml': /\.java$/, 'vitest-json': /(?<!\.d)\.(ts|tsx|js|jsx|mts|mjs|vue)$/ };
/** 測定から外すコメントと注釈。JaCoCo は、名前に Generated を含む注釈が付いたコードを除外する。 */
const EXCLUSION = /\b(v8|c8|istanbul)\s+ignore\b|\bStryker\s+disable\b|@[\w.]*Generated\b|@[\w.]*SuppressFBWarnings\b/;
const OWN_FILES = [CONFIG_FILE, BASELINE_FILE, EXCEPTIONS_FILE];
const ANY_SOURCE = /\.(java|ts|tsx|js|jsx|mts|mjs|vue)$/;

/** レポートを信頼できず、判定できない。 */
class NotMeasured extends Error {
  constructor(message: string, readonly findings: Finding[] = []) {
    super(message);
  }
}

interface Context {
  root: string;
  git: Git;
  base: string;
  config: Config;
  changes: Changes;
  baseline: Baseline;
  exempt: Exempt;
  warnings: string[];
  excluded: (file: string) => boolean;
}

/** @param today 例外の期限と比べる日付(YYYY-MM-DD)。 */
export function check(cwd: string, baseRef: string, today = localDate()): CheckResult {
  const git = new Git(cwd);
  const base = git.mergeBase(baseRef);
  const warnings: string[] = [];

  const settings = readTrusted(git, base, CONFIG_FILE, warnings);
  if (settings.text === undefined) throw new UsageError(`${CONFIG_FILE} がありません`);
  const config = parseConfig(settings.text);
  // 設定が変更前にあるなら、記録と例外も変更前の版だけを使う。変更自身が新しく置いて合格するのを防ぐ
  const companion = (name: string) => readTrusted(git, base, name, warnings, settings.source === 'working-tree').text;
  const known = companion(BASELINE_FILE);
  const exceptionText = companion(EXCEPTIONS_FILE);
  const exceptions = exceptionText === undefined ? [] : parseExceptions(exceptionText);
  const expired = exceptions.filter((e) => isExpired(e, today));
  for (const e of expired) warnings.push(`期限が切れた例外は使いません: ${e.gate} ${e.rule} ${e.file}(${e.expires} まで)`);

  const context: Context = {
    root: git.root,
    git,
    base,
    config,
    changes: git.changes(base),
    baseline: known === undefined ? {} : parseBaseline(known),
    exempt: exemptWith(exceptions.filter((e) => !expired.includes(e))),
    warnings,
    excluded: matcher(config.exclude),
  };
  warnUnowned(context, warnings);

  const gates = config.projects.flatMap((p) => [
    guard('branchCoverage', p, config.branchCoverageMin, () => measureCoverage(context, p)),
    ...(config.staticAnalysis
      ? [guard('staticAnalysis', p, config.staticAnalysis.maxNew, () => measureStaticAnalysis(context, p))]
      : []),
    ...(config.architecture
      ? [guard('architecture', p, config.architecture.maxNew, () => measureArchitecture(context, p))]
      : []),
    ...(config.testWeakening
      ? [guard('testWeakening', p, config.testWeakening.maxUnexplained, () => measureTestWeakening(context, p))]
      : []),
  ]);
  const failed = gates.some((g) => g.status === 'fail' || g.status === 'not_measured');
  return { verdict: failed ? 'fail' : 'pass', base, head: git.head(), configSource: settings.source, warnings, gates };
}

/** いまある指摘と違反をすべて既存として記録する内容を返す。 */
export function collectBaseline(cwd: string): Baseline {
  const { root } = new Git(cwd);
  const file = path.join(root, CONFIG_FILE);
  if (!existsSync(file)) throw new UsageError(`${CONFIG_FILE} がありません`);
  const config = parseConfig(readFileSync(file, 'utf8'));
  if (!config.staticAnalysis && !config.architecture) {
    throw new UsageError('gates.staticAnalysis と gates.architecture のどちらも設定されていません');
  }
  const excluded = matcher(config.exclude);
  try {
    const record = (read: (p: ProjectConfig) => Issue[]) =>
      Object.fromEntries(config.projects.map((p) => [p.name, toBaseline(read(p))]));
    const target = { root, config, excluded };
    return {
      ...(config.staticAnalysis && { staticAnalysis: record((p) => readIssues(target, p, 0)) }),
      ...(config.architecture && { architecture: record((p) => readViolations(target, p, 0)) }),
    };
  } catch (e) {
    throw e instanceof NotMeasured ? new UsageError(e.message) : e;
  }
}

/** 変更自身が判定を緩めるのを防ぐため、変更前にあるファイルは必ず変更前の版を読む。 */
function readTrusted(
  git: Git, base: string, name: string, warnings: string[], allowNew = true,
): { text?: string; source: CheckResult['configSource'] } {
  const file = path.join(git.root, name);
  const now = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  const before = git.fileAt(base, name);
  if (before !== undefined) {
    if (now !== before) warnings.push(`${name} が変更されています。この判定には変更前の版を使いました`);
    return { text: before, source: 'base' };
  }
  if (now !== undefined && !allowNew) {
    warnings.push(`${name} はこの変更で新しく置かれたため、使いませんでした。先に単独で取り込んでください`);
    return { source: 'base' };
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
  const touched = touchedIn(context, project);
  if (touched.length === 0) return 'プロジェクトに変更がありません';
  const issues = readIssues(context, project, newestChange(context.root, touched));
  return judgeNewIssues(
    'staticAnalysis', project.name, context.config.staticAnalysis!.maxNew, issues,
    context.baseline.staticAnalysis?.[project.name] ?? [],
    ({ file, snippet }) => ({ file: originalPath(context, file), snippet }),
    context.exempt,
  );
}

function measureArchitecture(context: Context, project: ProjectConfig): GateResult | string {
  const touched = touchedIn(context, project);
  if (touched.length === 0) return 'プロジェクトに変更がありません';
  const issues = readViolations(context, project, newestChange(context.root, touched));
  return judgeNewIssues(
    'architecture', project.name, context.config.architecture!.maxNew, issues,
    context.baseline.architecture?.[project.name] ?? [],
    ({ file, snippet }) => ({ file: originalPath(context, file), snippet: originalNames(context, project, snippet) }),
    context.exempt,
  );
}

/** 変更前後のテストコードを比べる。レポートは使わない。 */
function measureTestWeakening(context: Context, project: ProjectConfig): GateResult | string {
  const { root, git, base, changes } = context;
  const isTest = matcher(project.tests.map((t) => path.posix.join(project.root, t)));
  const files = touchedIn(context, project).filter((f) => (isTest(f) ? TEST_CODE : ANY_SOURCE).test(f));
  if (files.length === 0) return 'テストとソースに変更がありません';

  const take = (read: (file: string) => string | undefined): Snapshot => {
    const snapshot: Snapshot = { tests: [], mocks: new Map(), exclusions: new Map() };
    for (const file of files) {
      const text = read(file);
      if (text === undefined) continue;
      if (!isTest(file)) {
        const exclusions = text.split('\n').flatMap((line, i) => (EXCLUSION.test(line) ? [{ line: i + 1, text: squash(line) }] : []));
        snapshot.exclusions.set(file, exclusions);
        continue;
      }
      const { tests, mocks, broken } = parseTestCode(file, text);
      snapshot.tests.push(...tests.map((t) => ({ ...t, file })));
      snapshot.mocks.set(file, mocks);
      const warning = `構文を読み切れない箇所があり、テストの比較が不正確かもしれません: ${file}`;
      if (broken && !context.warnings.includes(warning)) context.warnings.push(warning);
    }
    return snapshot;
  };
  const before = take((file) => git.fileAt(base, file));
  const after = take((file) => {
    const full = path.join(root, file);
    return existsSync(full) ? readFileSync(full, 'utf8') : undefined;
  });
  return judgeTestWeakening(
    project.name, context.config.testWeakening!.maxUnexplained, before, after,
    (file) => changes.renamedFrom.get(file) ?? file, context.exempt,
  );
}

/** 行やファイルの削除でも指摘は増えうるため、追加行の有無では絞らない。 */
function touchedIn({ changes, excluded }: Context, project: ProjectConfig): string[] {
  return [...changes.touched].filter((f) => isInside(f, project.root) && !excluded(f) && !OWN_FILES.includes(f));
}

function originalPath({ changes }: Context, file: string): string {
  return changes.renamedFrom.get(file) ?? file;
}

/** 違反の文面にあるファイルとクラスの名前を、改名前に直す。 */
function originalNames({ changes }: Context, project: ProjectConfig, text: string): string {
  const names = [...changes.renamedFrom].flatMap(([to, from]): [string, string][] => {
    const [a, b] = [classNameOf(project, to), classNameOf(project, from)];
    return a !== undefined && b !== undefined
      ? [[a, b], [path.posix.basename(to), path.posix.basename(from)]]
      : [[to, from]];
  });
  return names.reduce((result, [to, from]) => {
    const escaped = to.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return result.replace(new RegExp(`(?<![\\p{L}\\p{N}_./])${escaped}(?![\\p{L}\\p{N}_])`, 'gu'), () => from);
  }, text);
}

function classNameOf(project: ProjectConfig, file: string): string | undefined {
  const source = project.sourceRoots.map((r) => `${path.posix.join(project.root, r)}/`).find((r) => file.startsWith(r));
  return source && file.endsWith('.java') ? file.slice(source.length, -'.java'.length).replaceAll('/', '.') : undefined;
}

function readViolations(
  { root, excluded }: Pick<Context, 'root' | 'config' | 'excluded'>, project: ProjectConfig, newest: number,
): Issue[] {
  return project.architecture.flatMap((source) => {
    const reports = source.format === 'depcruise-json'
      ? [readReport(root, project, source.path, newest, (text) => parseDepcruise(text, project.root))]
      : expand(root, project, source.path).map((file) =>
          readReport(root, project, file, newest, (text) => parseArchitectureTests(text, (name, f) => locateClass(root, project, name, f))),
        );
    const checked = new Set(reports.flatMap((r) => r.rules));
    const missing = source.rules.filter((r) => !checked.has(r));
    if (missing.length > 0) throw new NotMeasured(`検査されていない規則があります: ${missing.join(', ')}`);
    return reports.flatMap((r) => r.issues).filter((i) => !excluded(i.file));
  });
}

function expand(root: string, project: ProjectConfig, pattern: string): string[] {
  const directory = path.posix.dirname(pattern);
  const full = path.join(root, project.root, directory);
  const matches = picomatch(path.posix.basename(pattern));
  const files = existsSync(full) ? readdirSync(full).filter((f) => matches(f)).sort() : [];
  if (files.length === 0) throw new NotMeasured(`レポートがありません: ${path.posix.join(project.root, pattern)}`);
  return files.map((f) => path.posix.join(directory, f));
}

/** com.example.Order.total のような名前から、ファイルを探す。どこまでがパッケージかは名前だけでは分からない。 */
function locateClass(root: string, project: ProjectConfig, name: string, fileName: string): string {
  const parts = name.split(/[.$]/);
  for (const source of project.sourceRoots) {
    for (let i = parts.length; i > 0; i--) {
      const candidates = [`${parts.slice(0, i).join('/')}.java`, ...(fileName ? [`${parts.slice(0, i - 1).join('/')}/${fileName}`] : [])];
      for (const candidate of candidates) {
        const file = path.posix.join(project.root, source, candidate);
        if (existsSync(path.join(root, file))) return file;
      }
    }
  }
  return path.posix.normalize(project.root);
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
    return squash(lines.get(file)![line - 1] ?? '');
  };
  return project.sarif
    .flatMap((report) => readReport(root, project, report, newest, parseSarif))
    .filter((f) => atLeast(f.severity, config.staticAnalysis!.severity))
    .map((f): Issue => {
      const file = resolveUri(root, project, f);
      const message = `${f.message}${f.suppressed ? '(コメントで抑制されています)' : ''}`;
      return { rule: `${f.tool}/${f.rule}`, file, line: f.line, snippet: lineOf(file, f.line), message };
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

function squash(line: string): string {
  return line.trim().replace(/\s+/g, ' ');
}

function localDate(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}
