import { parseRuns } from './testRuns.js';

/** 性質を確かめた方法。上から順に強い。 */
export const METHODS = ['code-proof', 'design-model', 'property-test'] as const;
export type Method = (typeof METHODS)[number];

export type ProofFormat = 'jbmc-json' | 'alloy-receipt' | 'junit-xml';

export const METHOD_OF: Record<ProofFormat, Method> = {
  'jbmc-json': 'code-proof',
  'alloy-receipt': 'design-model',
  'junit-xml': 'property-test',
};

export interface Outcome {
  /** パッケージを除いた名前。JBMC と JUnit では「クラス.メソッド」、Alloy ではコマンドの名前。 */
  name: string;
  holds: boolean;
  /** 前提が矛盾していないことを、道具の結果だけで確かめられたか。undefined は、確かめる方法が別に要る。 */
  satisfiable?: boolean;
  /** 確かめた範囲。すべての入力なら undefined。 */
  scope?: string;
}

interface JbmcMessage {
  messageText?: string;
  cProverStatus?: string;
  result?: { property: string; status: string }[];
}

interface AlloyReceipt {
  commands?: Record<string, { type?: string; source?: string; solution?: { instances?: unknown[] }[] }>;
}

export const parseProofs: Record<ProofFormat, (text: string) => Outcome[]> = {
  'jbmc-json': (json) => {
    const messages = JSON.parse(json) as JbmcMessage[];
    if (!Array.isArray(messages)) throw new Error('JBMC の --json-ui の形ではありません');
    // 繰り返しを途中で打ち切っても、このオプションがないと成功と出る
    if (messages.some((m) => m.messageText?.includes('Use --unwinding-assertions'))) {
      throw new Error('--unwinding-assertions を付けずに実行しているため、証明とはいえません');
    }
    const status = messages.find((m) => m.cProverStatus !== undefined)?.cProverStatus;
    const results = messages.flatMap((m) => m.result ?? []);
    if (status !== 'success' && status !== 'failure') throw new Error('JBMC が最後まで実行されていません');
    const names = new Set(results.flatMap((r) => /^java::([^:]+):.*\.assertion\.\d+$/.exec(r.property)?.[1] ?? []));
    // 1 回の実行で確かめるのは 1 つのメソッドなので、呼び出した先の assert とは区別できなければならない
    if (names.size !== 1) throw new Error('assert を含むメソッドが 1 つに決まりません');
    return [{ name: short([...names][0]!), holds: status === 'success' && results.every((r) => r.status === 'SUCCESS') }];
  },
  'alloy-receipt': (json) => {
    const { commands } = JSON.parse(json) as AlloyReceipt;
    if (!commands) throw new Error('Alloy の receipt.json の形ではありません');
    const found = Object.entries(commands).map(([name, c]) => ({
      name, type: c.type, source: c.source ?? '', instance: (c.solution ?? []).some((s) => (s.instances ?? []).length > 0),
    }));
    // 矛盾した前提からは何でも導ける。例が 1 つでも見つかれば、前提を満たす状態がある
    const satisfiable = found.some((c) => c.instance);
    return found.filter((c) => c.type === 'check').map((c) => ({
      name: c.name, holds: !c.instance, satisfiable, scope: / for (.+?)(?: expect \d+)?$/s.exec(c.source)?.[1] ?? '既定の大きさ',
    }));
  },
  'junit-xml': (xml) => parseRuns['junit-xml'](xml).map((t) => ({
    name: short(t.name), holds: t.passed.every(Boolean), satisfiable: true, scope: '自動で作った多数の入力',
  })),
};

/** 先頭のパッケージを除く。 */
export function short(name: string): string {
  return name.replace(/^(?:[a-z_][\w$]*\.)+(?=[A-Z])/, '');
}
