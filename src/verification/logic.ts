import { parse } from 'yaml';
import { METHODS, type Method } from '../collectors/proofs.js';
import { list, object, relativePath, strings } from '../config.js';
import { UsageError } from '../types.js';

export interface Property {
  /** 開発の手法を知らない人にも読める文。 */
  text: string;
  /** どの方法で確かめるか。まだ確かめる方法がなければ undefined。 */
  by?: Method;
  /** 確かめた結果にある名前。code-proof では、パッケージを含む「クラス.メソッド」。 */
  name?: string;
  /** 前提を満たす入力があることを示す、必ず失敗するはずの検証の名前。 */
  reached?: string;
  /** 証明していない仮定。 */
  assumes: string[];
}

export interface Logic {
  id: string;
  name: string;
  /** 誤ると起きること。 */
  risk: string;
  /** 人が重要と指定した日。なければ候補で、網羅性に数えない。 */
  approved?: string;
  code: string[];
  properties: Property[];
}

export function parseLogic(text: string, file: string): Logic[] {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (e) {
    throw new UsageError(`${file} を読めません: ${(e as Error).message}`);
  }
  const root = object(raw, file, ['version', 'logic']);
  if (root.version !== 1) throw new UsageError(`${file}: version は 1 にしてください`);
  const logic = list(root.logic).map((value, i) => parseOne(value, `logic[${i}]`));
  const repeated = logic.find((l, i) => logic.findIndex((m) => m.id === l.id) !== i);
  if (repeated) throw new UsageError(`${file}: id が重複しています: ${repeated.id}`);
  return logic;
}

function parseOne(value: unknown, at: string): Logic {
  const l = object(value, at, ['id', 'name', 'risk', 'approved', 'code', 'properties']);
  const { approved } = l;
  if (approved !== undefined && (typeof approved !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(approved) || Number.isNaN(Date.parse(approved)))) {
    throw new UsageError(`${at}.approved は、人が指定した日を YYYY-MM-DD で書いてください`);
  }
  const code = strings(l.code, `${at}.code`).map((c) => relativePath(c, `${at}.code`));
  if (code.length === 0) throw new UsageError(`${at}.code が空です`);
  const properties = list(l.properties).map((p, i) => parseProperty(p, `${at}.properties[${i}]`));
  if (properties.length === 0) throw new UsageError(`${at}.properties が空です`);
  return {
    id: words(l.id, `${at}.id`), name: words(l.name, `${at}.name`), risk: words(l.risk, `${at}.risk`),
    ...(approved !== undefined && { approved }), code, properties,
  };
}

function parseProperty(value: unknown, at: string): Property {
  const p = object(value, at, ['text', 'by', 'name', 'reached', 'assumes']);
  const common = { text: words(p.text, `${at}.text`), assumes: strings(p.assumes ?? [], `${at}.assumes`) };
  if (p.by === undefined) {
    if (p.name !== undefined || p.reached !== undefined) throw new UsageError(`${at} に by がありません`);
    return common;
  }
  if (!METHODS.includes(p.by as Method)) throw new UsageError(`${at}.by は ${METHODS.join(' か ')} にしてください`);
  if (p.reached !== undefined && p.by !== 'code-proof') throw new UsageError(`${at}.reached は code-proof だけで使えます`);
  return {
    ...common, by: p.by as Method, name: words(p.name, `${at}.name`),
    ...(p.reached !== undefined && { reached: words(p.reached, `${at}.reached`) }),
  };
}

function words(value: unknown, at: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new UsageError(`${at} を文字列で書いてください`);
  return value;
}
