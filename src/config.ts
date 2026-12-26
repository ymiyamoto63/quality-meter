import { parse } from 'yaml';
import { UsageError } from './types.js';

export const CONFIG_FILE = 'quality-meter.yml';

export type CoverageFormat = 'jacoco-xml' | 'vitest-json';

export interface CoverageReport {
  format: CoverageFormat;
  /** プロジェクトのルートからの相対パス。 */
  path: string;
  /** jacoco-xml のみ。レポートのパッケージ名をファイルに対応付けるためのソースの置き場所。 */
  sourceRoots: string[];
}

export interface ProjectConfig {
  name: string;
  root: string;
  coverage: CoverageReport[];
  tests: string[];
}

export interface Config {
  projects: ProjectConfig[];
  branchCoverageMin: number;
  exclude: string[];
}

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

  const gates = object(root.gates, 'gates', ['branchCoverage']);
  const min = object(gates.branchCoverage, 'gates.branchCoverage', ['min']).min;
  if (typeof min !== 'number' || !(min >= 0 && min <= 100)) {
    throw new UsageError('gates.branchCoverage.min は 0 から 100 の数値にしてください');
  }
  return { projects, branchCoverageMin: min, exclude: strings(root.exclude ?? [], 'exclude') };
}

function parseProject(name: string, value: unknown): ProjectConfig {
  const at = `projects.${name}`;
  const p = object(value, at, ['root', 'coverage', 'tests']);
  const reports = Array.isArray(p.coverage) ? p.coverage : [p.coverage];
  if (reports.length === 0) throw new UsageError(`${at}.coverage が空です`);
  return {
    name,
    root: relativePath(p.root, `${at}.root`),
    coverage: reports.map((r) => parseReport(r, `${at}.coverage`)),
    tests: strings(p.tests ?? [], `${at}.tests`),
  };
}

function parseReport(value: unknown, at: string): CoverageReport {
  const c = object(value, at, ['format', 'path', 'sourceRoots']);
  if (!FORMATS.includes(c.format as CoverageFormat)) {
    throw new UsageError(`${at}.format は ${FORMATS.join(' か ')} にしてください`);
  }
  return {
    format: c.format as CoverageFormat,
    path: relativePath(c.path, `${at}.path`),
    sourceRoots: strings(c.sourceRoots ?? ['src/main/java'], `${at}.sourceRoots`),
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
