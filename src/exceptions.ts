import { parse } from 'yaml';
import { object } from './config.js';
import { UsageError, type Finding, type GateResult } from './types.js';

export const EXCEPTIONS_FILE = 'quality-meter-exceptions.yml';

export const EXCEPTION_GATES = ['staticAnalysis', 'architecture', 'testWeakening', 'specification', 'requirements', 'mutationScore'] as const;

export interface Exception {
  gate: (typeof EXCEPTION_GATES)[number];
  project: string;
  rule: string;
  file: string;
  /** 省略すると、そのファイルの同じ規則すべてが対象になる。 */
  target?: string;
  reason: string;
  /** この日まで有効。 */
  expires: string;
  /** 承認した人と日付。どちらもなければ、まだ承認されていない申請で、使わない。 */
  approvedBy?: string;
  approved?: string;
}

export type Exempt = (gate: GateResult['id'], project: string, finding: Finding) => Exception | undefined;

export function parseExceptions(text: string): Exception[] {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (e) {
    throw new UsageError(`${EXCEPTIONS_FILE} を読めません: ${(e as Error).message}`);
  }
  const root = object(raw, EXCEPTIONS_FILE, ['version', 'exceptions']);
  if (root.version !== 1) throw new UsageError(`${EXCEPTIONS_FILE}: version は 1 にしてください`);
  if (!Array.isArray(root.exceptions)) throw new UsageError(`${EXCEPTIONS_FILE}: exceptions は配列にしてください`);
  return root.exceptions.map((value, i) => parseException(value, `exceptions[${i}]`));
}

function parseException(value: unknown, at: string): Exception {
  const required = ['gate', 'project', 'rule', 'file', 'reason', 'expires'];
  const e = object(value, at, [...required, 'target', 'approvedBy', 'approved']);
  for (const name of required) {
    if (typeof e[name] !== 'string' || e[name].trim() === '') throw new UsageError(`${at}.${name} を文字列で書いてください`);
  }
  if (e.target !== undefined && typeof e.target !== 'string') throw new UsageError(`${at}.target は文字列にしてください`);
  const exception = e as unknown as Exception;
  if (!EXCEPTION_GATES.includes(exception.gate)) throw new UsageError(`${at}.gate は ${EXCEPTION_GATES.join(' か ')} にしてください`);
  if (!isDate(exception.expires)) throw new UsageError(`${at}.expires は 2027-01-31 の形の日付にしてください`);
  if ((e.approved === undefined) !== (e.approvedBy === undefined)) {
    throw new UsageError(`${at} の approvedBy と approved は、両方を書くか、両方を省いてください`);
  }
  if (e.approved !== undefined) {
    if (!isDate(e.approved)) throw new UsageError(`${at}.approved は 2027-01-31 の形の日付にしてください`);
    if (typeof e.approvedBy !== 'string' || e.approvedBy.trim() === '') throw new UsageError(`${at}.approvedBy を文字列で書いてください`);
  }
  return exception;
}

function isDate(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isApproved(exception: Exception): boolean {
  return exception.approved !== undefined;
}

export function isExpired(exception: Exception, today: string): boolean {
  return exception.expires < today;
}

export function exemptWith(exceptions: Exception[]): Exempt {
  return (gate, project, finding) =>
    exceptions.find(
      (e) =>
        e.gate === gate && e.project === project && e.rule === finding.rule && e.file === finding.file &&
        (e.target === undefined || e.target === finding.target),
    );
}
