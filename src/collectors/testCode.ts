import type { Node } from 'web-tree-sitter';
import { readTree } from './source.js';
import { readJava } from './testCodeJava.js';
import { readTypeScript } from './testCodeTypeScript.js';

/** 検証の強さ。0 は「値がある」程度、1 は一部や範囲だけ、2 は値の一致。 */
export type Strength = 0 | 1 | 2;

export interface Assertion {
  subject: string;
  matcher: string;
  expected: string;
  strength: Strength;
  /** 1 つの検証で、まとめて一致を確かめる値の数。1 つなら省く。 */
  values?: number;
  /** 条件が成り立ったときだけ実行される。 */
  conditional?: true;
  /** 共通の関数の中にある検証なら、その名前。 */
  helper?: string;
}

export interface TestCase {
  /** describe やクラスの名前を含む名前。 */
  name: string;
  line: number;
  /** 実行を止めたり絞ったりする指定。外側の describe やクラスに付いたものも含む。 */
  markers: string[];
  assertions: Assertion[];
  /** 前後の処理(beforeEach など)にある検証。同じ範囲のテストすべてに共通する。 */
  shared: Assertion[];
  /** 入力を変えて繰り返すテストの、入力の一覧。繰り返さなければ undefined。 */
  cases?: string[] | 'unknown';
  /** 性質テストで、自動で作る入力の数。指定がなければ 'default'。 */
  tries?: number | 'default';
  body: string;
}

export interface TestFile {
  tests: TestCase[];
  mocks: string[];
  /** 構文を読み切れなかった箇所がある。 */
  broken: boolean;
}

export const TEST_CODE = /\.(java|[cm]?[jt]sx?)$/;

export function parseTestCode(file: string, text: string): TestFile {
  return readTree(file, text, (root, isJava) => ({ ...(isJava ? readJava : readTypeScript)(root), broken: root.hasError }));
}

export function named(node: Node | null | undefined): Node[] {
  return (node?.namedChildren ?? []).filter((n): n is Node => n !== null && !n.type.endsWith('comment'));
}

export function flat(node: Node | null | undefined): string {
  return (node?.text ?? '').replace(/\s+/g, ' ').trim();
}

export function lineOf(node: Node): number {
  return node.startPosition.row + 1;
}

/** 固定値どうしの比較は、何も検証していない。 */
export function isLiteral(node: Node | undefined): boolean {
  return node !== undefined && /^(true|false|null|undefined|number|string|\w+_literal)$/.test(node.type) && node.type !== 'class_literal';
}

/** 条件が成り立ったときだけ実行される検証は、実行されないまま合格しうる。 */
export function conditionally(assertions: Assertion[]): Assertion[] {
  return assertions.map((a) => ({ ...a, strength: 0, conditional: true }));
}

/**
 * 文の並びの中の検証。途中で return するかもしれない if より後は、条件付きとみなす。
 * @param read 1 つの文の中の検証。
 */
export function inSequence(statements: Node[], read: (statement: Node) => Assertion[]): Assertion[] {
  let mayHaveLeft = false;
  const found: Assertion[] = [];
  for (const statement of statements) {
    const inside = read(statement);
    found.push(...(mayHaveLeft ? conditionally(inside) : inside));
    if (statement.type === 'return_statement') break;
    if (statement.type === 'if_statement' && leaves(statement)) mayHaveLeft = true;
  }
  return found;
}

function leaves(node: Node): boolean {
  if (node.type === 'return_statement') return true;
  if (/lambda|function|class|method/.test(node.type)) return false;
  return named(node).some(leaves);
}

export function contains(node: Node, type: string): boolean {
  return node.type === type || named(node).some((n) => contains(n, type));
}

/** 変数を、それ自身と比べている。呼び出しは、毎回同じ結果になることの確認でありうるため含めない。 */
export function comparesItself(subject: string, expected: string): boolean {
  return subject !== '' && subject === expected && !subject.includes('(');
}

/** a > 0 のような条件式を真偽で確かめる書き方は、値の一致より弱い。 */
export function isLooseCondition(node: Node | undefined): boolean {
  return node?.type === 'binary_expression' && !/^===?$/.test(node.childForFieldName('operator')?.text ?? '');
}
