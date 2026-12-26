import { parse } from 'yaml';
import type { Severity } from './collectors/sarif.js';
import { UsageError } from './types.js';

export const CONFIG_FILE = 'quality-meter.yml';

export type CoverageFormat = 'jacoco-xml' | 'vitest-json';

export interface CoverageReport {
  format: CoverageFormat;
  /** プロジェクトのルートからの相対パス。 */
  path: string;
}

export type ArchitectureFormat = 'depcruise-json' | 'junit-xml';

export interface ArchitectureSource {
  format: ArchitectureFormat;
  /** プロジェクトのルートからの相対パス。ファイル名には * を使える。 */
  path: string;
  /** レポートに必ず現れるべき規則。規則を消して合格することを防ぐ。 */
  rules: string[];
}

export interface ProjectConfig {
  name: string;
  root: string;
  coverage: CoverageReport[];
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
  requirements?: RequirementsConfig;
  exclude: string[];
}

export interface RequirementsConfig {
  /** 受け入れ基準を書いた Markdown。リポジトリのルートからの相対パスで、* を使える。 */
  specs: string[];
  /** Playwright の JSON レポート。リポジトリのルートからの相対パス。 */
  reports: string[];
  /** 満たすべき必須の受け入れ基準の割合。 */
  min: number;
}

const SEVERITIES: Severity[] = ['error', 'warning', 'note'];
const FORMATS: CoverageFormat[] = ['jacoco-xml', 'vitest-json'];
const ARCHITECTURE_FORMATS: ArchitectureFormat[] = ['depcruise-json', 'junit-xml'];

/** 書き間違いが黙って無視されると判定が緩むため、知らないキーはすべてエラーにする。 */
export function parseConfig(text: string): Config {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (e) {
    throw new UsageError(`${CONFIG_FILE} を読めません: ${(e as Error).message}`);
  }
  const root = object(raw, CONFIG_FILE, ['version', 'projects', 'requirements', 'gates', 'exclude']);
  if (root.version !== 1) throw new UsageError(`${CONFIG_FILE}: version は 1 にしてください`);

  const projects = Object.entries(object(root.projects, 'projects')).map(([name, value]) =>
    parseProject(name, value),
  );
  if (projects.length === 0) throw new UsageError('projects に1つ以上のプロジェクトを書いてください');

  const gates = object(root.gates, 'gates', ['branchCoverage', 'staticAnalysis', 'architecture', 'testWeakening', 'requirements']);
  const min = percentage(gates.branchCoverage, 'branchCoverage');
  const staticAnalysis = gates.staticAnalysis === undefined ? undefined : parseStaticAnalysis(gates.staticAnalysis);
  const architecture = gates.architecture === undefined ? undefined : { maxNew: limit(gates.architecture, 'architecture', 'maxNew') };
  const testWeakening =
    gates.testWeakening === undefined ? undefined : { maxUnexplained: limit(gates.testWeakening, 'testWeakening', 'maxUnexplained') };
  if (staticAnalysis) requireAll(projects, 'sarif', '静的解析のレポート');
  if (architecture) requireAll(projects, 'architecture', 'アーキテクチャ規則のレポート');
  if (testWeakening) requireAll(projects, 'tests', 'テストコードの場所');
  const requirements = parseRequirements(root.requirements, gates.requirements);
  if (requirements) requireAll(projects, 'tests', 'テストコードの場所');
  return { projects, branchCoverageMin: min, staticAnalysis, architecture, testWeakening, requirements, exclude: strings(root.exclude ?? [], 'exclude') };
}

function percentage(value: unknown, gate: string): number {
  const min = object(value, `gates.${gate}`, ['min']).min;
  if (typeof min !== 'number' || !(min >= 0 && min <= 100)) {
    throw new UsageError(`gates.${gate}.min は 0 から 100 の数値にしてください`);
  }
  return min;
}

function parseRequirements(value: unknown, gate: unknown): RequirementsConfig | undefined {
  if (value === undefined && gate === undefined) return undefined;
  const { specs, reports } = object(value, 'requirements', ['specs', 'reports']);
  const paths = (list: unknown, at: string) => {
    const found = strings(list, at).map((s) => relativePath(s, at));
    if (found.length === 0) throw new UsageError(`${at} が空です`);
    return found;
  };
  return {
    specs: paths(specs, 'requirements.specs'),
    reports: paths(reports, 'requirements.reports'),
    min: percentage(gate, 'requirements'),
  };
}

function requireAll(projects: ProjectConfig[], key: 'sarif' | 'architecture' | 'tests', what: string): void {
  const silent = projects.find((p) => p[key].length === 0);
  if (silent) throw new UsageError(`projects.${silent.name}.${key} に${what}を書いてください`);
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
  const p = object(value, at, ['root', 'coverage', 'sarif', 'architecture', 'sourceRoots', 'tests']);
  const reports = Array.isArray(p.coverage) ? p.coverage : [p.coverage];
  const architecture = p.architecture === undefined ? [] : Array.isArray(p.architecture) ? p.architecture : [p.architecture];
  if (reports.length === 0) throw new UsageError(`${at}.coverage が空です`);
  return {
    name,
    root: relativePath(p.root, `${at}.root`),
    coverage: reports.map((r) => parseReport(r, `${at}.coverage`)),
    sarif: strings(p.sarif ?? [], `${at}.sarif`).map((s) => relativePath(s, `${at}.sarif`)),
    architecture: architecture.map((a) => parseArchitecture(a, `${at}.architecture`)),
    sourceRoots: strings(p.sourceRoots ?? ['src/main/java'], `${at}.sourceRoots`),
    tests: strings(p.tests ?? [], `${at}.tests`),
  };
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

function parseReport(value: unknown, at: string): CoverageReport {
  const c = object(value, at, ['format', 'path']);
  if (!FORMATS.includes(c.format as CoverageFormat)) {
    throw new UsageError(`${at}.format は ${FORMATS.join(' か ')} にしてください`);
  }
  return {
    format: c.format as CoverageFormat,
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

function strings(value: unknown, at: string): string[] {
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
    throw new UsageError(`${at} は文字列の配列にしてください`);
  }
  return value;
}

function relativePath(value: unknown, at: string): string {
  if (typeof value !== 'string' || value === '' || value.startsWith('/') || value.split('/').includes('..')) {
    throw new UsageError(`${at} はリポジトリ内の相対パスにしてください`);
  }
  return value;
}
