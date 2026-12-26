import { UsageError } from './types.js';

export const BASELINE_FILE = 'quality-meter-baseline.json';

/** 既存の指摘。行番号は変更でずれるため持たず、該当行の内容(snippet)で同じ指摘かを見分ける。 */
export interface BaselineEntry {
  rule: string;
  file: string;
  snippet: string;
  count: number;
}

/** キーはプロジェクト名。 */
export type Baseline = Record<string, BaselineEntry[]>;

export function parseBaseline(text: string): Baseline {
  try {
    const raw = JSON.parse(text) as { version?: number; staticAnalysis?: Baseline };
    const entries = Object.values(raw.staticAnalysis ?? {}).flat();
    const valid = entries.every(
      (e) =>
        [e.rule, e.file, e.snippet].every((v) => typeof v === 'string') && Number.isInteger(e.count) && e.count > 0,
    );
    if (raw.version !== 1 || !raw.staticAnalysis || !valid) throw new Error('形が違います');
    return raw.staticAnalysis;
  } catch (e) {
    throw new UsageError(`${BASELINE_FILE} を読めません: ${(e as Error).message}`);
  }
}

export function formatBaseline(baseline: Baseline): string {
  return `${JSON.stringify({ version: 1, staticAnalysis: baseline }, null, 2)}\n`;
}
