/** 1つの分岐の行き先。JaCoCo は行ごとの件数しか出さないため、件数ぶんの Branch に展開する。 */
export interface Branch {
  /** 分岐元(条件式)の行と、行き先の行。どちらかが変更行なら判定の対象にする。 */
  lines: number[];
  covered: boolean;
  /** 別のレポートの同じ分岐と重ねるための、ソースの中の位置。JaCoCo では入らない。 */
  at?: string;
}

/** 実行できる処理。JaCoCo では 1 行、Vitest では同じ行から始まる文を 1 つとする。 */
export interface Step {
  /** 始まりの行を先頭に置く。どれかが変更行なら判定の対象にする。 */
  lines: number[];
  covered: boolean;
}

export interface FileCoverage {
  branches: Branch[];
  steps: Step[];
}

/** キーはリポジトリのルートからの相対パス。 */
export type CoverageByFile = Map<string, FileCoverage>;

/** 変更後のファイルにある変更行。キーはリポジトリのルートからの相対パス。行の削除だけなら空の集合になる。 */
export type ChangedLines = Map<string, Set<number>>;

export interface Changes {
  lines: ChangedLines;
  /** 削除したファイルと改名前のパスも含む、変更に関わるすべてのパス。 */
  touched: Set<string>;
  /** 改名後のパスから改名前のパスへの対応。 */
  renamedFrom: Map<string, string>;
}

export type GateStatus = 'pass' | 'fail' | 'not_applicable' | 'not_measured';

export interface Finding {
  file: string;
  line?: number;
  message: string;
  /** 例外ファイルで対象を指すときに使う、規則と対象の名前。 */
  rule?: string;
  target?: string;
}

export interface GateResult {
  id: 'branchCoverage' | 'staticAnalysis' | 'architecture' | 'testWeakening' | 'specification' | 'requirements' | 'mutationScore';
  project: string;
  status: GateStatus;
  /** branchCoverage、mutationScore、requirements は小数第1位で切り捨てた百分率、ほかは例外を除いた件数。 */
  value?: number;
  threshold: number;
  covered?: number;
  total?: number;
  /** 変更した処理のうち、実行したもの。branchCoverage にだけ入る。分岐がなければ value もこの値になり、covered と total は入らない。 */
  steps?: { value: number; threshold: number; covered: number; total: number };
  /** 重要ロジックだけの値。mutationScore で、変更に重要ロジックが含まれるときに入る。 */
  critical?: { value: number; threshold: number; covered: number; total: number };
  reason: string;
  findings: Finding[];
  /** 承認済みの例外に当たるため、合否に数えなかったもの。 */
  exempted?: Finding[];
  /** 合否に数えないが、人に見てほしい変更。 */
  notices?: Finding[];
}

export interface CheckResult {
  verdict: 'pass' | 'fail';
  base: string;
  head: string;
  /** 設定を読んだ場所。変更自身が設定を緩めて合格するのを防ぐため、通常は base を使う。 */
  configSource: 'base' | 'working-tree';
  warnings: string[];
  gates: GateResult[];
}

/** 判定以前の失敗(設定の誤り、Git の失敗など)。終了コード 2 で終わる。 */
export class UsageError extends Error {}
