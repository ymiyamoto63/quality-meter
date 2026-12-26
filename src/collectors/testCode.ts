import { createRequire } from 'node:module';
import { Language, Parser, type Node } from 'web-tree-sitter';
import { readJava } from './testCodeJava.js';
import { readTypeScript } from './testCodeTypeScript.js';

/** 検証の強さ。0 は「値がある」程度、1 は一部や範囲だけ、2 は値の一致。 */
export type Strength = 0 | 1 | 2;

export interface Assertion {
  subject: string;
  matcher: string;
  expected: string;
  strength: Strength;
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
  /** 直接書かれた入力の件数。数えられなければ undefined。 */
  cases?: number;
  body: string;
}

export interface TestFile {
  tests: TestCase[];
  mocks: string[];
  /** 構文を読み切れなかった箇所がある。 */
  broken: boolean;
}

const require = createRequire(import.meta.url);
await Parser.init();
const [java, typescript, tsx] = await Promise.all(
  ['tree-sitter-java/tree-sitter-java.wasm', 'tree-sitter-typescript/tree-sitter-typescript.wasm', 'tree-sitter-typescript/tree-sitter-tsx.wasm']
    .map((wasm) => Language.load(require.resolve(wasm))),
);

export const TEST_CODE = /\.(java|[cm]?[jt]sx?)$/;

export function parseTestCode(file: string, text: string): TestFile {
  const isJava = file.endsWith('.java');
  const parser = new Parser();
  parser.setLanguage(isJava ? java! : /\.[jt]sx$/.test(file) ? tsx! : typescript!);
  const tree = parser.parse(text)!;
  try {
    return { ...(isJava ? readJava : readTypeScript)(tree.rootNode), broken: tree.rootNode.hasError };
  } finally {
    tree.delete();
    parser.delete();
  }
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

/** a > 0 のような条件式を真偽で確かめる書き方は、値の一致より弱い。 */
export function isLooseCondition(node: Node | undefined): boolean {
  return node?.type === 'binary_expression' && !/^===?$/.test(node.childForFieldName('operator')?.text ?? '');
}
