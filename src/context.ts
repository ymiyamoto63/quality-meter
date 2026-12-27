import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import picomatch from 'picomatch';
import { BASELINE_FILE, parseBaseline, type Baseline } from './baseline.js';
import { CONFIG_FILE, parseConfig, type Config, type ProjectConfig } from './config.js';
import { EXCEPTIONS_FILE, exemptWith, isApproved, isExpired, parseExceptions, type Exempt } from './exceptions.js';
import { Git } from './git.js';
import { UsageError, type Changes, type CheckResult, type Finding, type GateResult } from './types.js';

export const OWN_FILES = [CONFIG_FILE, BASELINE_FILE, EXCEPTIONS_FILE];

/** レポートを信頼できず、判定できない。 */
export class NotMeasured extends Error {
  constructor(message: string, readonly findings: Finding[] = []) {
    super(message);
  }
}

export interface Context {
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

/** 変更自身が判定を緩めるのを防ぐため、変更前にあるファイルは必ず変更前の版を読む。 */
export function readTrusted(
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

export function guard(
  id: GateResult['id'], project: string, threshold: number, measure: () => GateResult | string,
): GateResult {
  const common = { id, project, threshold };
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

/** 行やファイルの削除でも指摘は増えうるため、追加行の有無では絞らない。 */
export function touchedIn({ changes, excluded }: Context, project: ProjectConfig): string[] {
  return [...changes.touched].filter((f) => isInside(f, project.root) && !excluded(f) && !OWN_FILES.includes(f));
}

export function originalPath({ changes }: Context, file: string): string {
  return changes.renamedFrom.get(file) ?? file;
}

export function readReport<T>(
  root: string, project: Pick<ProjectConfig, 'root'>, report: string, newestSource: number, read: (text: string) => T,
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

export function newestChange(root: string, files: Iterable<string>): number {
  const existing = [...files].map((f) => path.join(root, f)).filter((f) => existsSync(f));
  return Math.max(0, ...existing.map((f) => statSync(f).mtimeMs));
}

export function fromAbsolute(root: string, file: string): string {
  return path.relative(realpathSync(root), file).split(path.sep).join('/');
}

export function matcher(patterns: string[]): (file: string) => boolean {
  return patterns.length === 0 ? () => false : picomatch(patterns, { dot: true });
}

/** リポジトリのルートからのパスが、プロジェクトのテストかを判定する。 */
export function testMatcher(project: ProjectConfig): (file: string) => boolean {
  return matcher(project.tests.map((t) => path.posix.join(project.root, t)));
}

export function isInside(file: string, root: string): boolean {
  const normalized = path.posix.normalize(root).replace(/\/$/, '');
  return normalized === '.' || file.startsWith(`${normalized}/`);
}

export function squash(line: string): string {
  return line.trim().replace(/\s+/g, ' ');
}

export function localDate(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/** @param today 例外の期限と比べる日付(YYYY-MM-DD)。 */
export function prepare(
  cwd: string, baseRef: string, today: string,
): { context: Context; configSource: CheckResult['configSource'] } {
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
  const pending = exceptions.filter((e) => !isApproved(e));
  for (const e of pending) warnings.push(`承認の記録がない例外は使いません: ${e.gate} ${e.rule} ${e.file}`);
  const expired = exceptions.filter((e) => isApproved(e) && isExpired(e, today));
  for (const e of expired) warnings.push(`期限が切れた例外は使いません: ${e.gate} ${e.rule} ${e.file}(${e.expires} まで)`);

  const context: Context = {
    root: git.root,
    git,
    base,
    config,
    changes: git.changes(base),
    baseline: known === undefined ? {} : parseBaseline(known),
    exempt: exemptWith(exceptions.filter((e) => !pending.includes(e) && !expired.includes(e))),
    warnings,
    excluded: matcher(config.exclude),
  };
  return { context, configSource: settings.source };
}

export function conclude(
  { git, base, warnings }: Context, configSource: CheckResult['configSource'], gates: GateResult[],
): CheckResult {
  const failed = gates.some((g) => g.status === 'fail' || g.status === 'not_measured');
  return { verdict: failed ? 'fail' : 'pass', base, head: git.head(), configSource, warnings, gates };
}
