import { existsSync, globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { METHOD_OF, parseProofs, short, type Method, type Outcome } from '../collectors/proofs.js';
import { CONFIG_FILE, parseConfig } from '../config.js';
import { Git } from '../git.js';
import { UsageError } from '../types.js';
import { parseLogic, type Logic, type Property } from './logic.js';

/** open は確かめる方法がまだない性質、invalid は結果を信頼できない性質。 */
export type PropertyStatus = 'holds' | 'violated' | 'invalid' | 'open';

export interface CheckedProperty extends Property {
  status: PropertyStatus;
  scope?: string;
  problem?: string;
}

/** verified はすべての性質を証明か設計の検証で、tested は一部を多数の入力で確かめた状態。 */
export type LogicStatus = 'verified' | 'tested' | 'partial' | 'none' | 'broken';

export interface CheckedLogic extends Omit<Logic, 'properties'> {
  status: LogicStatus;
  properties: CheckedProperty[];
}

export interface Coverage {
  logic: number;
  verified: number;
  tested: number;
  properties: number;
  /** 確かめられた性質の、方法ごとの数。 */
  held: Record<Method, number>;
  assumptions: number;
}

export interface Verification {
  verdict: 'pass' | 'fail';
  commit: string;
  coverage: Coverage;
  /** 人が重要と指定した処理。 */
  logic: CheckedLogic[];
  /** 指定を待っている候補。どの数にも含まない。 */
  candidates: CheckedLogic[];
  problems: string[];
}

export function verify(cwd: string): Verification {
  const git = new Git(cwd);
  const read = (file: string) => {
    if (!existsSync(path.join(git.root, file))) throw new UsageError(`${file} がありません`);
    return readFileSync(path.join(git.root, file), 'utf8');
  };
  const { verification } = parseConfig(read(CONFIG_FILE));
  if (!verification) throw new UsageError('verification が設定されていません');
  const all = parseLogic(read(verification.logic), verification.logic);
  const problems: string[] = [];
  const outcomes = new Map<string, Outcome>();
  for (const { format, path: pattern } of verification.reports) {
    const files = globSync(pattern, { cwd: git.root }).sort();
    if (files.length === 0) problems.push(`検証の結果がありません: ${pattern}`);
    for (const file of files) {
      try {
        for (const o of parseProofs[format](readFileSync(path.join(git.root, file), 'utf8'))) {
          const key = `${METHOD_OF[format]} ${o.name}`;
          const before = outcomes.get(key);
          outcomes.set(key, before ? { ...o, holds: before.holds && o.holds } : o);
        }
      } catch (e) {
        problems.push(`検証の結果を読めません: ${file}(${(e as Error).message})`);
      }
    }
  }
  const checked = all.map((l) => {
    const moved = l.code.filter((c) => globSync(c, { cwd: git.root }).length === 0);
    if (moved.length > 0) problems.push(`${l.id} のコードが見つかりません: ${moved.join('、')}`);
    const properties = l.properties.map((p): CheckedProperty => ({ ...p, ...judge(p, outcomes) }));
    return { ...l, properties, status: moved.length > 0 ? 'broken' as const : statusOf(properties) };
  });
  const logic = checked.filter((l) => l.approved !== undefined);
  return {
    verdict: logic.some((l) => l.status === 'broken') ? 'fail' : 'pass',
    commit: git.head(), coverage: count(logic), logic, candidates: checked.filter((l) => l.approved === undefined), problems,
  };
}

function judge({ by, name, reached }: Property, outcomes: Map<string, Outcome>): Pick<CheckedProperty, 'status' | 'scope' | 'problem'> {
  if (by === undefined) return { status: 'open' };
  const found = outcomes.get(`${by} ${short(name!)}`);
  if (!found) return { status: 'invalid', problem: `検証の結果に ${name} がありません` };
  const scope = found.scope !== undefined && { scope: found.scope };
  if (!found.holds) return { status: 'violated', ...scope };
  if (found.satisfiable === undefined) {
    if (reached === undefined) return { status: 'invalid', problem: '前提が矛盾していないことを確かめる reached がありません' };
    const witness = outcomes.get(`${by} ${short(reached)}`);
    if (!witness) return { status: 'invalid', problem: `検証の結果に ${reached} がありません` };
    if (witness.holds) return { status: 'invalid', problem: `前提を満たす入力がありません(${reached} が失敗しない)` };
  } else if (!found.satisfiable) {
    return { status: 'invalid', ...scope, problem: '前提を満たす例が 1 つも見つからず、前提が矛盾しているおそれがあります' };
  }
  return { status: 'holds', ...scope };
}

function statusOf(properties: CheckedProperty[]): LogicStatus {
  const has = (s: PropertyStatus) => properties.some((p) => p.status === s);
  if (has('violated') || has('invalid')) return 'broken';
  if (!has('holds')) return 'none';
  if (has('open')) return 'partial';
  return properties.some((p) => p.by === 'property-test') ? 'tested' : 'verified';
}

function count(logic: CheckedLogic[]): Coverage {
  const properties = logic.flatMap((l) => l.properties);
  const held = (m: Method) => properties.filter((p) => p.status === 'holds' && p.by === m).length;
  return {
    logic: logic.length,
    verified: logic.filter((l) => l.status === 'verified').length,
    tested: logic.filter((l) => l.status === 'tested').length,
    properties: properties.length,
    held: { 'code-proof': held('code-proof'), 'design-model': held('design-model'), 'property-test': held('property-test') },
    assumptions: properties.reduce((sum, p) => sum + p.assumes.length, 0),
  };
}
