import { parse } from 'yaml';
import type { Severity } from './collectors/sarif.js';
import type { EvidenceKind } from './collectors/playwright.js';
import { METHOD_OF, type ProofFormat } from './collectors/proofs.js';
import { UsageError } from './types.js';

export const CONFIG_FILE = 'quality-meter.yml';

export type CoverageFormat = 'jacoco-xml' | 'vitest-json';

export interface Report<F> {
  format: F;
  /** プロジェクトのルートからの相対パス。 */
  path: string;
}

export type CoverageReport = Report<CoverageFormat>;

export type MutationFormat = 'stryker-json' | 'pit-xml';

export type ArchitectureFormat = 'depcruise-json' | 'junit-xml';

export interface ArchitectureSource {
  format: ArchitectureFormat;
  /** プロジェクトのルートからの相対パス。ファイル名には * を使える。 */
  path: string;
  /** レポートに必ず現れるべき規則。規則を消して合格することを防ぐ。 */
  rules: string[];
}

export interface MutationSource extends Report<MutationFormat> {
  /** ツールの設定で変異を入れない対象。レポートからは分からないため、測定漏れと区別するために書く。プロジェクトのルートからの相対パス。 */
  exclude: string[];
}

export interface ProjectConfig {
  name: string;
  root: string;
  coverage: CoverageReport[];
  /** 分けて実行した結果をまとめて読めるよう、パスには * を使える。 */
  mutation: MutationSource[];
  /** 人が指定した重要ロジック。ミューテーションスコアの基準を高くする。 */
  critical: string[];
  /** SARIF 形式のレポート。プロジェクトのルートからの相対パス。 */
  sarif: string[];
  architecture: ArchitectureSource[];
  /** JaCoCo や SpotBugs のレポートにあるパッケージ内のパスを、ファイルに対応付けるために使う。 */
  sourceRoots: string[];
  tests: string[];
}

export interface Config {
  projects: ProjectConfig[];
  branchCoverageMin: number;
  /** 設定に書かれていなければ判定しない。 */
  staticAnalysis?: { maxNew: number; severity: Severity };
  architecture?: { maxNew: number };
  testWeakening?: { maxUnexplained: number };
  /** required が false なら、レポートが 1 つもないときは判定しない。ミューテーションテストを毎回は実行しないアプリで使う。 */
  mutationScore?: { min: number; criticalMin: number; required: boolean };
  requirements?: RequirementsConfig;
  trends?: TrendsConfig;
  verification?: VerificationConfig;
  exclude: string[];
}

export type RunFormat = 'playwright-json' | 'junit-xml';

/** 合否には使わず、推移だけを見る指標。パスはリポジトリのルートからの相対パス。 */
export interface TrendsConfig {
  duplication?: Report<'jscpd-json'>;
  /** 同じコミットで繰り返したテストの結果。path に * を使える。 */
  repeatedTests: Report<RunFormat>[];
  deployments?: {
    /** デプロイする GitHub Actions のワークフローのファイル名。 */
    workflow: string;
    /** 新しい版に切り替える手順の名前。この手順まで進まなかった実行は、デプロイと数えない。 */
    step: string;
    /** 障害への対応として予定外に出した変更に付ける、pull request のラベル。 */
    reworkLabel: string;
    /** ラベルを付け始めた日(YYYY-MM-DD)。これより前のデプロイは、手戻りかどうかを不明とする。 */
    reworkSince?: string;
    /** qm deployments が書き、qm record が読むファイル。 */
    path: string;
  };
}

/** 重要ロジックの形式検証。パスはリポジトリのルートからの相対パス。 */
export interface VerificationConfig {
  /** 重要ロジックと、その性質を書いたファイル。 */
  logic: string;
  /** 検証の結果。path に * を使える。 */
  reports: Report<ProofFormat>[];
}

export interface RequirementsConfig {
  /** 受け入れ基準を書いた Markdown。リポジトリのルートからの相対パスで、* を使える。annotation を使う場合は空。 */
  specs: string[];
  /** 要件の番号と文章をテストのコードに書く場合の、Playwright の注釈の種類。 */
  annotation?: string;
  /** 注釈に番号だけを書いた要件の文章。番号から文章への対応を書いた JSON で、annotation とともに使う。 */
  texts?: string;
  /** Playwright の JSON レポート。リポジトリのルートからの相対パス。 */
  reports: string[];
  /** 満たすべき必須の受け入れ基準の割合。 */
  min: number;
  /** 必須の受け入れ基準ごとに求める証跡。 */
  evidence: EvidenceKind[];
}

const EVIDENCE: EvidenceKind[] = ['screenshot', 'video'];
const SEVERITIES: Severity[] = ['error', 'warning', 'note'];
const FORMATS: CoverageFormat[] = ['jacoco-xml', 'vitest-json'];
const MUTATION_FORMATS: MutationFormat[] = ['stryker-json', 'pit-xml'];
const RUN_FORMATS: RunFormat[] = ['playwright-json', 'junit-xml'];
const ARCHITECTURE_FORMATS: ArchitectureFormat[] = ['depcruise-json', 'junit-xml'];

/** 書き間違いが黙って無視されると判定が緩むため、知らないキーはすべてエラーにする。 */
export function parseConfig(text: string): Config {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (e) {
    throw new UsageError(`${CONFIG_FILE} を読めません: ${(e as Error).message}`);
  }
  const root = object(raw, CONFIG_FILE, ['version', 'projects', 'requirements', 'trends', 'verification', 'gates', 'exclude']);
  if (root.version !== 1) throw new UsageError(`${CONFIG_FILE}: version は 1 にしてください`);

  const projects = Object.entries(object(root.projects, 'projects')).map(([name, value]) =>
    parseProject(name, value),
  );
  if (projects.length === 0) throw new UsageError('projects に1つ以上のプロジェクトを書いてください');

  const gates = object(root.gates, 'gates', ['branchCoverage', 'staticAnalysis', 'architecture', 'testWeakening', 'requirements', 'mutationScore']);
  const min = percentage(gates.branchCoverage, 'branchCoverage');
  const staticAnalysis = gates.staticAnalysis === undefined ? undefined : parseStaticAnalysis(gates.staticAnalysis);
  const architecture = gates.architecture === undefined ? undefined : { maxNew: limit(gates.architecture, 'architecture', 'maxNew') };
  const testWeakening =
    gates.testWeakening === undefined ? undefined : { maxUnexplained: limit(gates.testWeakening, 'testWeakening', 'maxUnexplained') };
  if (staticAnalysis) requireSome(projects, 'sarif', '静的解析のレポート');
  if (architecture) requireSome(projects, 'architecture', 'アーキテクチャ規則のレポート');
  if (testWeakening) requireAll(projects, 'tests', 'テストコードの場所');
  const mutationScore = gates.mutationScore === undefined ? undefined : parseMutationScore(gates.mutationScore);
  if (mutationScore) requireSome(projects, 'mutation', 'ミューテーションテストのレポート');
  const requirements = parseRequirements(root.requirements, gates.requirements);
  if (requirements) requireAll(projects, 'tests', 'テストコードの場所');
  return { projects, branchCoverageMin: min, staticAnalysis, architecture, testWeakening, mutationScore, requirements, trends: parseTrends(root.trends), verification: parseVerification(root.verification), exclude: strings(root.exclude ?? [], 'exclude') };
}

function parseVerification(value: unknown): VerificationConfig | undefined {
  if (value === undefined) return undefined;
  const { logic, reports } = object(value, 'verification', ['logic', 'reports']);
  return {
    logic: relativePath(logic, 'verification.logic'),
    reports: list(reports).map((r) => parseReport(r, 'verification.reports', Object.keys(METHOD_OF) as ProofFormat[])),
  };
}

function parseTrends(value: unknown): TrendsConfig | undefined {
  if (value === undefined) return undefined;
  const { duplication, repeatedTests, deployments } = object(value, 'trends', ['duplication', 'repeatedTests', 'deployments']);
  return {
    ...(duplication !== undefined && { duplication: parseReport(duplication, 'trends.duplication', ['jscpd-json' as const]) }),
    repeatedTests: repeatedTests === undefined ? [] : list(repeatedTests).map((r) => parseReport(r, 'trends.repeatedTests', RUN_FORMATS)),
    ...(deployments !== undefined && { deployments: parseDeployments(deployments) }),
  };
}

function parseDeployments(value: unknown): TrendsConfig['deployments'] {
  const at = 'trends.deployments';
  const d = object(value, at, ['workflow', 'step', 'reworkLabel', 'reworkSince', 'path']);
  const text = (key: string) => {
    const found = d[key];
    if (typeof found !== 'string' || found.trim() === '') throw new UsageError(`${at}.${key} を文字列で書いてください`);
    return found;
  };
  if (d.reworkSince !== undefined && (typeof d.reworkSince !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d.reworkSince) || Number.isNaN(Date.parse(d.reworkSince)))) {
    throw new UsageError(`${at}.reworkSince は YYYY-MM-DD の日付にしてください`);
  }
  return {
    ...(d.reworkSince !== undefined && { reworkSince: d.reworkSince }),
    workflow: text('workflow'), step: text('step'), reworkLabel: text('reworkLabel'), path: relativePath(d.path, `${at}.path`),
  };
}

function parseMutationScore(value: unknown): Config['mutationScore'] {
  const { min, criticalMin, required = true } = object(value, 'gates.mutationScore', ['min', 'criticalMin', 'required']);
  if (typeof required !== 'boolean') throw new UsageError('gates.mutationScore.required は true か false にしてください');
  return { required, min: percentage({ min }, 'mutationScore'), criticalMin: percentage({ criticalMin }, 'mutationScore', 'criticalMin') };
}

function percentage(value: unknown, gate: string, key = 'min'): number {
  const min = object(value, `gates.${gate}`, [key])[key];
  if (typeof min !== 'number' || !(min >= 0 && min <= 100)) {
    throw new UsageError(`gates.${gate}.${key} は 0 から 100 の数値にしてください`);
  }
  return min;
}

function parseRequirements(value: unknown, gate: unknown): RequirementsConfig | undefined {
  if (value === undefined && gate === undefined) return undefined;
  const { specs, annotation, texts, reports, evidence } = object(value, 'requirements', ['specs', 'annotation', 'texts', 'reports', 'evidence']);
  if ((specs === undefined) === (annotation === undefined)) {
    throw new UsageError('requirements には specs か annotation のどちらか 1 つを書いてください');
  }
  if (annotation !== undefined && (typeof annotation !== 'string' || annotation.trim() === '')) {
    throw new UsageError('requirements.annotation を文字列で書いてください');
  }
  if (texts !== undefined && (typeof texts !== 'string' || annotation === undefined)) {
    throw new UsageError('requirements.texts は、annotation とともに文字列で書いてください');
  }
  const kinds = strings(evidence ?? [], 'requirements.evidence');
  const unknown = kinds.find((k) => !(EVIDENCE as string[]).includes(k));
  if (unknown !== undefined) throw new UsageError(`requirements.evidence は ${EVIDENCE.join(' か ')} にしてください: ${unknown}`);
  const paths = (list: unknown, at: string) => {
    const found = strings(list, at).map((s) => relativePath(s, at));
    if (found.length === 0) throw new UsageError(`${at} が空です`);
    return found;
  };
  return {
    specs: specs === undefined ? [] : paths(specs, 'requirements.specs'),
    ...(annotation !== undefined && { annotation }),
    ...(texts !== undefined && { texts: relativePath(texts, 'requirements.texts') }),
    reports: paths(reports, 'requirements.reports'),
    min: percentage(gate, 'requirements'),
    evidence: kinds as EvidenceKind[],
  };
}

function requireAll(projects: ProjectConfig[], key: 'tests', what: string): void {
  const silent = projects.find((p) => p[key].length === 0);
  if (silent) throw new UsageError(`projects.${silent.name}.${key} に${what}を書いてください`);
}

/** レポートを出せないプロジェクトがあってもよい。その判定は「対象なし」として結果に理由を出す。 */
function requireSome(projects: ProjectConfig[], key: 'sarif' | 'mutation' | 'architecture', what: string): void {
  if (projects.every((p) => p[key].length === 0)) throw new UsageError(`1つ以上のプロジェクトの ${key} に${what}を書いてください`);
}

function limit(value: unknown, gate: string, key: string): number {
  const n = object(value, `gates.${gate}`, [key])[key];
  if (!Number.isInteger(n) || (n as number) < 0) throw new UsageError(`gates.${gate}.${key} は 0 以上の整数にしてください`);
  return n as number;
}

function parseStaticAnalysis(value: unknown): Config['staticAnalysis'] {
  const at = 'gates.staticAnalysis';
  const { maxNew, severity } = object(value, at, ['maxNew', 'severity']);
  if (!Number.isInteger(maxNew) || (maxNew as number) < 0) throw new UsageError(`${at}.maxNew は 0 以上の整数にしてください`);
  if (!SEVERITIES.includes(severity as Severity)) {
    throw new UsageError(`${at}.severity は ${SEVERITIES.join(' か ')} にしてください`);
  }
  return { maxNew: maxNew as number, severity: severity as Severity };
}

function parseProject(name: string, value: unknown): ProjectConfig {
  const at = `projects.${name}`;
  const p = object(value, at, ['root', 'coverage', 'mutation', 'critical', 'sarif', 'architecture', 'sourceRoots', 'tests']);
  const reports = list(p.coverage);
  const architecture = p.architecture === undefined ? [] : list(p.architecture);
  const mutation = p.mutation === undefined ? [] : list(p.mutation);
  if (reports.length === 0) throw new UsageError(`${at}.coverage が空です`);
  return {
    name,
    root: relativePath(p.root, `${at}.root`),
    coverage: reports.map((r) => parseReport(r, `${at}.coverage`, FORMATS)),
    mutation: mutation.map((m) => parseMutation(m, `${at}.mutation`)),
    critical: strings(p.critical ?? [], `${at}.critical`),
    sarif: strings(p.sarif ?? [], `${at}.sarif`).map((s) => relativePath(s, `${at}.sarif`)),
    architecture: architecture.map((a) => parseArchitecture(a, `${at}.architecture`)),
    sourceRoots: strings(p.sourceRoots ?? ['src/main/java'], `${at}.sourceRoots`),
    tests: strings(p.tests ?? [], `${at}.tests`),
  };
}

function parseMutation(value: unknown, at: string): MutationSource {
  const { exclude = [], ...report } = object(value, at, ['format', 'path', 'exclude']);
  return { ...parseReport(report, at, MUTATION_FORMATS), exclude: strings(exclude, `${at}.exclude`) };
}

function parseArchitecture(value: unknown, at: string): ArchitectureSource {
  const a = object(value, at, ['format', 'path', 'rules']);
  if (!ARCHITECTURE_FORMATS.includes(a.format as ArchitectureFormat)) {
    throw new UsageError(`${at}.format は ${ARCHITECTURE_FORMATS.join(' か ')} にしてください`);
  }
  const rules = strings(a.rules, `${at}.rules`);
  if (rules.length === 0) throw new UsageError(`${at}.rules に必ず検査する規則の名前を書いてください`);
  const file = relativePath(a.path, `${at}.path`);
  if (file.split('/').slice(0, -1).some((s) => s.includes('*'))) {
    throw new UsageError(`${at}.path で * を使えるのはファイル名だけです`);
  }
  return { format: a.format as ArchitectureFormat, path: file, rules };
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value];
}

function parseReport<F extends string>(value: unknown, at: string, formats: F[]): Report<F> {
  const c = object(value, at, ['format', 'path']);
  if (!formats.includes(c.format as F)) {
    throw new UsageError(`${at}.format は ${formats.join(' か ')} にしてください`);
  }
  return {
    format: c.format as F,
    path: relativePath(c.path, `${at}.path`),
  };
}

export function object(value: unknown, at: string, allowed?: string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new UsageError(`${at} がないか、形が違います`);
  }
  const unknown = allowed && Object.keys(value).find((k) => !allowed.includes(k));
  if (unknown) throw new UsageError(`${at} に知らない項目があります: ${unknown}`);
  return value as Record<string, unknown>;
}

export function strings(value: unknown, at: string): string[] {
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
    throw new UsageError(`${at} は文字列の配列にしてください`);
  }
  return value;
}

export function relativePath(value: unknown, at: string): string {
  if (typeof value !== 'string' || value === '' || value.startsWith('/') || value.split('/').includes('..')) {
    throw new UsageError(`${at} はリポジトリ内の相対パスにしてください`);
  }
  return value;
}
