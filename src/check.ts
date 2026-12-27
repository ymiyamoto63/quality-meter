import { existsSync, globSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import picomatch from 'picomatch';
import type { Baseline } from './baseline.js';
import { parseDepcruise } from './collectors/depcruise.js';
import { parseJacoco } from './collectors/jacoco.js';
import { parseArchitectureTests } from './collectors/junit.js';
import { parsePit, parseStryker, type Mutant } from './collectors/mutation.js';
import { atLeast, parseSarif, type SarifFinding } from './collectors/sarif.js';
import { parseTestCode, TEST_CODE } from './collectors/testCode.js';
import { overlay, parseVitest } from './collectors/vitest.js';
import { CONFIG_FILE, parseConfig, type CoverageReport, type ProjectConfig } from './config.js';
import {
  conclude, fromAbsolute, guard, isInside, localDate, matcher, newestChange, NotMeasured, originalPath, prepare, readReport, squash,
  testMatcher, touchedIn, type Context,
} from './context.js';
import { EXCEPTIONS_FILE, exemptWith, parseExceptions } from './exceptions.js';
import { judgeBranchCoverage } from './gates/branchCoverage.js';
import { judgeMutationScore } from './gates/mutationScore.js';
import { judgeNewIssues, toBaseline, type Issue } from './gates/newIssues.js';
import { judgeTestWeakening, type Snapshot } from './gates/testWeakening.js';
import { Git } from './git.js';
import { measureSpecification, WHOLE } from './requirements.js';
import { UsageError, type ChangedLines, type CheckResult, type CoverageByFile, type GateResult } from './types.js';

const JAVA = /\.java$/;
const FRONTEND = /(?<!\.d)\.(ts|tsx|js|jsx|mts|mjs|vue)$/;
const SOURCE = { 'jacoco-xml': JAVA, 'pit-xml': JAVA, 'vitest-json': FRONTEND, 'stryker-json': FRONTEND };
/** 測定から外すコメントと注釈。JaCoCo は、名前に Generated を含む注釈が付いたコードを除外する。 */
const EXCLUSION = /\b(v8|c8|istanbul)\s+ignore\b|\bStryker\s+disable\b|@[\w.]*Generated\b|@[\w.]*SuppressFBWarnings\b/;
const NO_REPORT = '設定にレポートの指定がないため、判定していません';
const ANY_SOURCE = /\.(java|ts|tsx|js|jsx|mts|mjs|vue)$/;

/** @param today 例外の期限と比べる日付(YYYY-MM-DD)。 */
export function check(cwd: string, baseRef: string, today = localDate()): CheckResult {
  const { context, configSource } = prepare(cwd, baseRef, today);
  const { config, warnings } = context;
  warnUnowned(context, warnings);

  const gates = config.projects.flatMap((p) => [
    guard('branchCoverage', p.name, config.branchCoverageMin, () => measureCoverage(context, p)),
    ...(config.mutationScore
      ? [guard('mutationScore', p.name, config.mutationScore.min, () => measureMutationScore(context, p))]
      : []),
    ...(config.staticAnalysis
      ? [guard('staticAnalysis', p.name, config.staticAnalysis.maxNew, () => measureStaticAnalysis(context, p))]
      : []),
    ...(config.architecture
      ? [guard('architecture', p.name, config.architecture.maxNew, () => measureArchitecture(context, p))]
      : []),
    ...(config.testWeakening
      ? [guard('testWeakening', p.name, config.testWeakening.maxUnexplained, () => measureTestWeakening(context, p))]
      : []),
  ]);
  if (config.requirements) gates.push(guard('specification', WHOLE, 0, () => measureSpecification(context)));
  warnUsedExceptions(context, gates);
  return conclude(context, configSource, gates);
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

function measureCoverage(context: Context, project: ProjectConfig): GateResult | string {
  const { root, config } = context;
  const sources = changedSources(context, project, project.coverage.map((c) => SOURCE[c.format]));
  if (sources.size === 0) return '対象のソースに変更がありません';

  const newest = newestChange(root, sources.keys());
  const coverage: CoverageByFile = new Map();
  for (const report of project.coverage) {
    const parsed = readReport(root, project, report.path, newest, (text) => parseCoverage(root, project, report, text));
    for (const [file, found] of parsed) {
      const known = coverage.get(file);
      coverage.set(file, known ? overlay(known, found) : found);
    }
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

/** 変更行のあるソース。テストは含めない。 */
function changedSources({ changes, excluded }: Context, project: ProjectConfig, patterns: RegExp[]): ChangedLines {
  const isTest = testMatcher(project);
  return new Map(
    [...changes.lines].filter(
      ([file, lines]) =>
        lines.size > 0 && !excluded(file) && isInside(file, project.root) &&
        patterns.some((p) => p.test(file)) && !isTest(file),
    ),
  );
}

function measureMutationScore(context: Context, project: ProjectConfig): GateResult | string {
  if (project.mutation.length === 0) return NO_REPORT;
  const { root, config } = context;
  const sources = changedSources(context, project, project.mutation.map((m) => SOURCE[m.format]));
  if (sources.size === 0) return '対象のソースに変更がありません';

  // テストだけを直してもスコアは変わるため、テストも含めた変更より新しいレポートを求める
  const newest = newestChange(root, touchedIn(context, project));
  const mutants = new Map<string, Mutant[]>();
  const inScope = new Set<string>();
  const isCritical = matcher(project.critical.map((c) => path.posix.join(project.root, c)));
  const reports = project.mutation.flatMap(({ format, path: pattern }) => {
    const found = globSync(pattern, { cwd: path.join(root, project.root) }).sort();
    return (found.length > 0 ? found : [pattern]).map((report) => ({ format, path: report, exists: found.length > 0 }));
  });
  if (!config.mutationScore!.required && reports.every((r) => !r.exists)) {
    const critical = [...sources.keys()].filter(isCritical);
    if (critical.length > 0) {
      context.warnings.push(`重要ロジックを変えていますが、ミューテーションテストを実行していません: ${critical.join(', ')}`);
    }
    return 'ミューテーションテストを実行していないため、判定していません';
  }
  for (const { format, path: report } of reports) {
    const parsed = readReport(root, project, report, newest, format === 'pit-xml' ? parsePit : parseStryker);
    const resolve = (file: string) =>
      format === 'pit-xml' ? resolveInProject(root, project, file) : path.posix.normalize(path.posix.join(project.root, file));
    // 分けて実行した結果に同じファイルが重なっても、変異を二重に数えない
    for (const [file, found] of parsed.mutants) if (!mutants.has(resolve(file))) mutants.set(resolve(file), found);
    for (const file of sources.keys()) {
      const relative = path.posix.relative(path.posix.normalize(project.root), file);
      if (parsed.inScope?.(relative, (pattern, f) => matcher([pattern])(f))) inScope.add(file);
    }
  }
  const unmutated = matcher(project.mutation.flatMap((m) => m.exclude.map((e) => path.posix.join(project.root, e))));
  const missing = [...sources.keys()].filter(
    (f) => !unmutated(f) && !mutants.has(f) && !inScope.has(f) && (!f.endsWith('.java') || mustBeMutated(readFileSync(path.join(root, f), 'utf8'))),
  );
  if (missing.length > 0) {
    throw new NotMeasured(
      '変更したファイルがミューテーションテストの対象に入っていません(PIT では targetClasses、StrykerJS では mutate の設定を確認してください)',
      missing.map((file) => ({ file, message: 'ミューテーションテストの対象に入っていません' })),
    );
  }
  const textOf = (file: string, line: number) => squash(readFileSync(path.join(root, file), 'utf8').split('\n')[line - 1] ?? '');
  return judgeMutationScore(project.name, config.mutationScore!, sources, mutants, isCritical, textOf, context.exempt);
}

/** PIT のレポートには、変異の候補がないクラスが現れない。候補があるはずのファイルだけを、測定漏れとして扱う。 */
function mustBeMutated(text: string): boolean {
  return mustBeReported('.java', text) || /\breturn\b(?!\s*(null|this)?\s*;)/.test(withoutComments(text));
}

/** プロジェクトのルートの絶対パス。 */
export function projectRoot(cwd: string, name: string): string {
  const { root } = new Git(cwd);
  const file = path.join(root, CONFIG_FILE);
  if (!existsSync(file)) throw new UsageError(`${CONFIG_FILE} がありません`);
  const project = parseConfig(readFileSync(file, 'utf8')).projects.find((p) => p.name === name);
  if (!project) throw new UsageError(`projects に ${name} がありません`);
  return path.join(root, project.root);
}

/** 変更したソースだけにミューテーションテストを絞るための、各ツールに渡す指定。 */
export function mutationTargets(cwd: string, baseRef: string, name: string): string {
  const { context } = prepare(cwd, baseRef, localDate());
  const project = context.config.projects.find((p) => p.name === name);
  if (!project) throw new UsageError(`projects に ${name} がありません`);
  const formats = project.mutation.map((m) => m.format);
  return [...changedSources(context, project, formats.map((f) => SOURCE[f])).keys()]
    // 入れ子のクラスも含めるため、末尾に * を付ける
    .map((f) => { const cls = classNameOf(project, f); return cls ? `${cls}*` : path.posix.relative(path.posix.normalize(project.root), f); })
    .join(',');
}

function parseCoverage(root: string, project: ProjectConfig, report: CoverageReport, text: string): CoverageByFile {
  return report.format === 'jacoco-xml'
    ? parseJacoco(text, (p) => resolveInProject(root, project, p))
    : parseVitest(text, (p) => fromAbsolute(root, p));
}

function measureStaticAnalysis(context: Context, project: ProjectConfig): GateResult | string {
  if (project.sarif.length === 0) return NO_REPORT;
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
  if (project.architecture.length === 0) return NO_REPORT;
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
  const isTest = testMatcher(project);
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

/**
 * Java のインターフェースなど、実行する命令がないファイルは JaCoCo のレポートに現れない。
 * 分岐らしい記述があるのに現れない Java ファイルだけを、測定漏れとして扱う。
 * フロントエンドは coverage.include を設定すれば型だけのファイルも現れるため、常に測定漏れとする。
 */
function mustBeReported(file: string, text: string): boolean {
  if (!file.endsWith('.java')) return true;
  const code = withoutComments(text);
  // 最後の選択肢は三項演算子。ワイルドカード(List<?>)は除く
  return /\b(if|for|while|switch|catch)\s*\(|&&|\|\||\?(?!\s*(?:>|,|extends\b|super\b))/.test(code);
}

function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
}

/** テスト弱体化とミューテーションスコアの例外は、1 回の変更で役目を終える。残すと、期限まで同じ対象の別の変更も通してしまう。 */
function warnUsedExceptions({ root, warnings }: Context, gates: GateResult[]): void {
  const file = path.join(root, EXCEPTIONS_FILE);
  if (!existsSync(file)) return;
  const remaining = exemptWith(parseExceptions(readFileSync(file, 'utf8')));
  const used = gates
    .filter((g) => g.id === 'testWeakening' || g.id === 'mutationScore')
    .flatMap((g) => (g.exempted ?? []).filter((f) => remaining(g.id, g.project, f)).map((f) => f.target ?? f.file));
  if (used.length > 0) {
    warnings.push(`この変更で使った例外が残っています。この変更の中で ${EXCEPTIONS_FILE} から消してください(判定には変更前の版を使います): ${[...new Set(used)].join(', ')}`);
  }
}

function warnUnowned({ config, changes, excluded }: Context, warnings: string[]): void {
  const files = [...changes.lines.keys()].filter(
    (f) => ANY_SOURCE.test(f) && !excluded(f) && !config.projects.some((p) => isInside(f, p.root)),
  );
  if (files.length > 0) warnings.push(`どのプロジェクトにも属さないため測定していません: ${files.join(', ')}`);
}

