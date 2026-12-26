import { UsageError } from './types.js';

export const BASELINE_FILE = 'quality-meter-baseline.json';

/** 既存の指摘。行番号は変更でずれるため持たず、該当箇所の内容(snippet)で同じ指摘かを見分ける。 */
export interface BaselineEntry {
  rule: string;
  file: string;
  snippet: string;
  count: number;
}

/** 内側のキーはプロジェクト名。 */
export interface Baseline {
  staticAnalysis?: Record<string, BaselineEntry[]>;
  architecture?: Record<string, BaselineEntry[]>;
}

export function parseBaseline(text: string): Baseline {
  try {
    const { version, ...baseline } = JSON.parse(text) as Baseline & { version?: number };
    const valid = entriesOf(baseline).every(
      (e) =>
        [e.rule, e.file, e.snippet].every((v) => typeof v === 'string') && Number.isInteger(e.count) && e.count > 0,
    );
    if (version !== 1 || !valid) throw new Error('形が違います');
    return baseline;
  } catch (e) {
    throw new UsageError(`${BASELINE_FILE} を読めません: ${(e as Error).message}`);
  }
}

export function formatBaseline(baseline: Baseline): string {
  return `${JSON.stringify({ version: 1, ...baseline }, null, 2)}\n`;
}

export function entriesOf(baseline: Baseline): BaselineEntry[] {
  return [baseline.staticAnalysis, baseline.architecture].flatMap((g) => Object.values(g ?? {}).flat());
}
