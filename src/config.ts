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

export interface ProjectConfig {
  name: string;
  root: string;
  coverage: CoverageReport[];
  /** SARIF 形式のレポート。プロジェクトのルートからの相対パス。 */
  sarif: string[];
  /** JaCoCo や SpotBugs のレポートにあるパッケージ内のパスを、ファイルに対応付けるために使う。 */
  sourceRoots: string[];
  tests: string[];
}

export interface Config {
  projects: ProjectConfig[];
  branchCoverageMin: number;
  /** 設定に書かれていなければ判定しない。 */
  staticAnalysis?: { maxNew: number; severity: Severity };
  exclude: string[];
}

const SEVERITIES: Severity[] = ['error', 'warning', 'note'];
const FORMATS: CoverageFormat[] = ['jacoco-xml', 'vitest-json'];

/** 書き間違いが黙って無視されると判定が緩むため、知らないキーはすべてエラーにする。 */
export function parseConfig(text: string): Config {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (e) {
    throw new UsageError(`${CONFIG_FILE} を読めません: ${(e as Error).message}`);
  }
  const root = object(raw, CONFIG_FILE, ['version', 'projects', 'gates', 'exclude']);
  if (root.version !== 1) throw new UsageError(`${CONFIG_FILE}: version は 1 にしてください`);

  const projects = Object.entries(object(root.projects, 'projects')).map(([name, value]) =>
    parseProject(name, value),
  );
  if (projects.length === 0) throw new UsageError('projects に1つ以上のプロジェクトを書いてください');

  const gates = object(root.gates, 'gates', ['branchCoverage', 'staticAnalysis']);
  const min = object(gates.branchCoverage, 'gates.branchCoverage', ['min']).min;
  if (typeof min !== 'number' || !(min >= 0 && min <= 100)) {
    throw new UsageError('gates.branchCoverage.min は 0 から 100 の数値にしてください');
  }
  const staticAnalysis = gates.staticAnalysis === undefined ? undefined : parseStaticAnalysis(gates.staticAnalysis);
  const silent = staticAnalysis && projects.find((p) => p.sarif.length === 0);
  if (silent) throw new UsageError(`projects.${silent.name}.sarif に静的解析のレポートを書いてください`);
  return { projects, branchCoverageMin: min, staticAnalysis, exclude: strings(root.exclude ?? [], 'exclude') };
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
  const p = object(value, at, ['root', 'coverage', 'sarif', 'sourceRoots', 'tests']);
  const reports = Array.isArray(p.coverage) ? p.coverage : [p.coverage];
  if (reports.length === 0) throw new UsageError(`${at}.coverage が空です`);
  return {
    name,
    root: relativePath(p.root, `${at}.root`),
    coverage: reports.map((r) => parseReport(r, `${at}.coverage`)),
    sarif: strings(p.sarif ?? [], `${at}.sarif`).map((s) => relativePath(s, `${at}.sarif`)),
    sourceRoots: strings(p.sourceRoots ?? ['src/main/java'], `${at}.sourceRoots`),
    tests: strings(p.tests ?? [], `${at}.tests`),
  };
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

function object(value: unknown, at: string, allowed?: string[]): Record<string, unknown> {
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
