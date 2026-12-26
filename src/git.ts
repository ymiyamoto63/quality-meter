import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { UsageError, type ChangedLines, type Changes } from './types.js';

export class Git {
  readonly root: string;

  constructor(cwd: string) {
    this.root = run(cwd, ['rev-parse', '--show-toplevel']).trim();
  }

  head(): string {
    return this.git('rev-parse', 'HEAD').trim();
  }

  /** コミットしていない変更がない。 */
  isClean(): boolean {
    return this.git('status', '--porcelain').trim() === '';
  }

  /** HEAD のコミットの件名。 */
  subject(): string {
    return this.git('log', '-1', '--format=%s').trim();
  }

  /** リモートの名前を優先する。作業場所のフォルダー名は、リポジトリの名前と違うことがあるため。 */
  repositoryName(): string {
    let remote = '';
    try {
      remote = this.git('remote', 'get-url', 'origin').trim();
    } catch {
      // origin がないリポジトリでも使えるようにする
    }
    return path.basename(remote.replace(/\/+$/, ''), '.git') || path.basename(this.root);
  }

  mergeBase(ref: string): string {
    // ref が "-" で始まってもオプションとして解釈させない
    const commit = this.git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();
    return this.git('merge-base', commit, 'HEAD').trim();
  }

  /** そのコミットにファイルがなければ undefined。 */
  fileAt(commit: string, file: string): string | undefined {
    if (this.git('ls-tree', '--name-only', commit, '--', file).trim() === '') return undefined;
    return this.git('show', `${commit}:${file}`);
  }

  /** commit を省くと、作業ツリーにあるもの(未追跡を含む)を返す。 */
  files(commit?: string): string[] {
    const out = commit
      ? this.git('ls-tree', '-r', '-z', '--name-only', commit)
      : this.git('ls-files', '--cached', '--others', '--exclude-standard', '-z');
    const files = [...new Set(out.split('\0'))].filter((f) => f !== '');
    return commit ? files : files.filter((f) => existsSync(path.join(this.root, f)));
  }

  /** from(含まない)から to(含む)までのコミット。どちらかが履歴になければ undefined。 */
  commitsBetween(from: string, to: string): { sha: string; subject: string }[] | undefined {
    try {
      const out = this.git('log', '--format=%H%x09%s', '--end-of-options', `${from}..${to}`);
      return out.split('\n').filter((l) => l !== '').map((l) => ({ sha: l.slice(0, 40), subject: l.slice(41) }));
    } catch {
      return undefined;
    }
  }

  /** コミット前の手元でも同じ判定ができるよう、作業ツリー(未追跡を含む)と比べる。 */
  changes(base: string): Changes {
    const diff = this.git(
      '-c', 'core.quotePath=false', 'diff', '--unified=0', '--no-color', '--no-ext-diff', '--no-textconv',
      '--find-renames', '--src-prefix=a/', '--dst-prefix=b/', base, '--',
    );
    const lines = parseDiff(diff);
    const { touched, renamedFrom } = this.changedPaths(base);
    for (const file of this.git('ls-files', '--others', '--exclude-standard', '-z').split('\0')) {
      if (file === '') continue;
      const count = readFileSync(path.join(this.root, file), 'utf8').split('\n').length;
      touched.add(file);
      lines.set(file, new Set(Array.from({ length: count }, (_, i) => i + 1)));
    }
    return { lines, touched, renamedFrom };
  }

  private changedPaths(base: string): Pick<Changes, 'touched' | 'renamedFrom'> {
    const fields = this.git('diff', '--name-status', '--find-renames', '-z', base, '--').split('\0');
    const touched = new Set<string>();
    const renamedFrom = new Map<string, string>();
    for (let i = 0; i + 1 < fields.length; ) {
      const status = fields[i++]!;
      const from = fields[i++]!;
      touched.add(from);
      if (status.startsWith('R')) {
        const to = fields[i++]!;
        touched.add(to);
        renamedFrom.set(to, from);
      }
    }
    return { touched, renamedFrom };
  }

  private git(...args: string[]): string {
    return run(this.root, args);
  }
}

function run(cwd: string, args: string[]): string {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 512 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    const detail = String((e as { stderr?: unknown }).stderr ?? (e as Error).message).trim();
    throw new UsageError(`git ${args.find((a) => !a.startsWith('-'))} に失敗しました: ${detail}`);
  }
}

export function parseDiff(diff: string): ChangedLines {
  const changed: ChangedLines = new Map();
  let lines: Set<number> | undefined;
  let skip = 0;
  for (const text of diff.split('\n')) {
    // 本文に "+++ b/..." のような行があってもヘッダと取り違えないよう、件数ぶん読み飛ばす
    if (skip > 0) {
      if (!text.startsWith('\\')) skip--;
      continue;
    }
    if (text.startsWith('+++ ')) {
      const file = text.slice(4).replace(/\t$/, '');
      lines = file === '/dev/null' ? undefined : new Set();
      if (lines) changed.set(unquote(file).replace(/^b\//, ''), lines);
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk) {
      const removed = Number(hunk[1] ?? 1);
      const start = Number(hunk[2]);
      const added = Number(hunk[3] ?? 1);
      for (let i = 0; i < added; i++) lines?.add(start + i);
      skip = removed + added;
    }
  }
  return changed;
}

function unquote(file: string): string {
  return file.startsWith('"') ? (JSON.parse(file) as string) : file;
}
