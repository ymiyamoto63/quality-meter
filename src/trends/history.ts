import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { UsageError } from '../types.js';

/** 1 回の測定。測れなかった指標は持たず、0 と区別する。 */
export interface TrendRecord {
  version: 1;
  /** 測定した日時(ISO 8601)。 */
  at: string;
  commit: string;
  /** キーはプロジェクト名。 */
  structure?: Record<string, Structure>;
  tests?: TestStability;
  deployments?: DeploymentCounts;
}

export interface Structure {
  /** 空行と import を除いた行数。 */
  lines: number;
  /** そのうち、ほかの場所と重複している行数。 */
  duplicated?: number;
  /** 複雑度 × √行数 の合計と、そのうち複雑な関数が占める分。 */
  mass: number;
  complexMass: number;
  functions: number;
  complexFunctions: number;
  /** 整理の候補。複雑度 × √行数 の大きい順。 */
  hotspots: { file: string; line: number; name: string; complexity: number }[];
}

export interface TestStability {
  /** 2 回以上実行したテストの数。 */
  total: number;
  /** 同じコミットで結果が変わったテストの数。 */
  unstable: number;
  /** 1 件あたりの最多の実行回数。 */
  runs: number;
  names: string[];
}

export interface DeploymentCounts {
  /** 数えた期間の日数。 */
  days: number;
  total: number;
  /** 手当てが必要になったデプロイ。失敗したものと、次に障害対応のデプロイが続いたもの。 */
  failed: number;
  /** 障害対応のために予定外に出したデプロイ。total は、障害対応かどうかが分かるものだけ。 */
  rework?: { count: number; total: number };
}

/** 1 行に 1 件の JSON を、古い順に返す。 */
export function readHistory(file: string): TrendRecord[] {
  if (!existsSync(file)) throw new UsageError(`推移の記録がありません: ${file}`);
  return parseHistory(readFileSync(file, 'utf8'), file);
}

function parseHistory(text: string, file: string): TrendRecord[] {
  const records = text.split('\n').flatMap((line, i) => {
    if (line.trim() === '') return [];
    try {
      const record = JSON.parse(line) as TrendRecord;
      if (record.version !== 1 || Number.isNaN(Date.parse(record.at)) || typeof record.commit !== 'string') throw new Error('形が違います');
      return [record];
    } catch (e) {
      throw new UsageError(`${file} の ${i + 1} 行目を読めません: ${(e as Error).message}`);
    }
  });
  return records.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** 同じ日時の記録は置き換える。測り直しても、点が重ならない。 */
export function addToHistory(file: string, record: TrendRecord): void {
  const others = existsSync(file) ? parseHistory(readFileSync(file, 'utf8'), file).filter((r) => r.at !== record.at) : [];
  const all = [...others, record].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  writeFileSync(file, all.map((r) => `${JSON.stringify(r)}\n`).join(''));
}
