import { XMLParser, XMLValidator } from 'fast-xml-parser';
import path from 'node:path';

export interface Mutant {
  line: number;
  /** 変異の種類。 */
  rule: string;
  change: string;
  outcome: 'detected' | 'survived' | 'uncovered';
}

export interface MutationReport {
  /** キーは、StrykerJS では実行した場所から、PIT ではパッケージからの相対パス。 */
  mutants: Map<string, Mutant[]>;
  /** 変異を入れる対象だったか。レポートから分からなければ undefined。 */
  inScope?: (file: string, matches: (pattern: string, file: string) => boolean) => boolean;
}

interface StrykerMutant {
  mutatorName: string;
  replacement?: string;
  status: string;
  location: { start: { line: number } };
}
interface StrykerReport {
  files?: Record<string, { mutants?: StrykerMutant[] }>;
  config?: { mutate?: string[] };
}

// コンパイルできない変異や、設定で対象から外した変異は、分母に含めない
const STRYKER: Record<string, Mutant['outcome'] | 'excluded'> = {
  Killed: 'detected', Timeout: 'detected', Survived: 'survived', NoCoverage: 'uncovered',
  CompileError: 'excluded', RuntimeError: 'excluded', Ignored: 'excluded',
};
const PIT: Record<string, Mutant['outcome'] | 'excluded'> = {
  KILLED: 'detected', TIMED_OUT: 'detected', MEMORY_ERROR: 'detected', SURVIVED: 'survived', NO_COVERAGE: 'uncovered',
  NON_VIABLE: 'excluded', RUN_ERROR: 'excluded',
};

export function parseStryker(json: string): MutationReport {
  const report = JSON.parse(json) as StrykerReport;
  if (!report.files) throw new Error('StrykerJS の JSON の形ではありません');
  const patterns = report.config?.mutate;
  // 変更行を範囲から外していても、レポートからは分からない
  if (patterns?.some((p) => /:\d+(:\d+)?-\d+(:\d+)?$/.test(p))) throw new Error('行の範囲を指定した結果は使えません');
  const mutants: MutationReport['mutants'] = new Map();
  for (const [file, { mutants: found = [] }] of Object.entries(report.files)) {
    mutants.set(path.posix.normalize(file), found.flatMap((m) =>
      convert(STRYKER, m.status, { line: m.location.start.line, rule: m.mutatorName, change: (m.replacement ?? '').replace(/\s+/g, ' ') }),
    ));
  }
  return {
    mutants,
    // 変異の候補がないファイルは files に現れないため、対象の指定で見分ける
    inScope: patterns && ((file, matches) => {
      const hit = (p: string) => matches(p.replace(/^\.\//, ''), file);
      return patterns.some((p) => !p.startsWith('!') && hit(p)) && !patterns.some((p) => p.startsWith('!') && hit(p.slice(1)));
    }),
  };
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: (name) => name === 'mutation',
});

interface PitMutation { '@status': string; sourceFile: string; mutatedClass: string; lineNumber: string; mutator: string; description?: string }

export function parsePit(xml: string): MutationReport {
  const valid = XMLValidator.validate(xml);
  if (valid !== true) throw new Error(`XML が壊れています: ${valid.err.msg}`);
  const root = (parser.parse(xml) as { mutations?: { mutation?: PitMutation[] } | '' }).mutations;
  if (root === undefined) throw new Error('PIT の XML の形ではありません');
  const mutants: MutationReport['mutants'] = new Map();
  for (const m of (root || {}).mutation ?? []) {
    const file = path.posix.join(...m.mutatedClass.split('.').slice(0, -1), m.sourceFile);
    const rule = m.mutator.split('.').at(-1)!.replace(/Mutator$/, '');
    const list = mutants.get(file) ?? [];
    list.push(...convert(PIT, m['@status'], { line: Number(m.lineNumber), rule, change: m.description ?? '' }));
    mutants.set(file, list);
  }
  return { mutants };
}

function convert(table: typeof PIT, status: string, mutant: Omit<Mutant, 'outcome'>): Mutant[] {
  const outcome = table[status];
  if (!outcome) throw new Error(`最後まで実行されていない変異があります: ${status}`);
  return outcome === 'excluded' ? [] : [{ ...mutant, outcome }];
}
