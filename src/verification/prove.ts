import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CONFIG_FILE, parseConfig } from '../config.js';
import { Git } from '../git.js';
import { UsageError } from '../types.js';
import { parseLogic } from './logic.js';

/** 1 つの検証にかける時間の上限。 */
const TIMEOUT = 10 * 60_000;

/**
 * 重要ロジックのファイルにある証明を、JBMC で 1 つずつ実行する。成否は qm verification が判定する。
 * @param classpath コンパイル済みのクラスの場所。リポジトリのルートからの相対パスを : で区切る。
 */
export function prove(cwd: string, { classpath, output, unwind }: { classpath: string; output: string; unwind: number }): string[] {
  const git = new Git(cwd);
  const { verification } = parseConfig(readFileSync(path.join(git.root, CONFIG_FILE), 'utf8'));
  if (!verification) throw new UsageError('verification が設定されていません');
  const logic = parseLogic(readFileSync(path.join(git.root, verification.logic), 'utf8'), verification.logic);
  const names = [...new Set(logic.flatMap((l) => l.properties).filter((p) => p.by === 'code-proof').flatMap((p) => [p.name!, ...(p.reached ? [p.reached] : [])]))];
  mkdirSync(output, { recursive: true });
  for (const name of names) {
    const run = spawnSync('jbmc', [
      name.slice(0, name.lastIndexOf('.')), '--function', name, '--cp', classpath,
      '--unwind', String(unwind), '--unwinding-assertions', '--json-ui',
    ], { cwd: git.root, encoding: 'utf8', timeout: TIMEOUT, maxBuffer: 1024 ** 3 });
    if ((run.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') throw new UsageError('jbmc コマンドがありません。Ubuntu では apt-get install jbmc で入ります');
    // 時間切れや異常終了の途中までの出力も残し、読む側で不合格にする
    writeFileSync(path.join(output, `${name}.json`), run.stdout);
  }
  return names;
}
