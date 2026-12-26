import { createRequire } from 'node:module';
import { Language, Parser, type Node } from 'web-tree-sitter';

const require = createRequire(import.meta.url);
await Parser.init();
const [java, typescript, tsx] = await Promise.all(
  ['tree-sitter-java/tree-sitter-java.wasm', 'tree-sitter-typescript/tree-sitter-typescript.wasm', 'tree-sitter-typescript/tree-sitter-tsx.wasm']
    .map((wasm) => Language.load(require.resolve(wasm))),
);

/** 構文木は read の中でだけ使える。 */
export function readTree<T>(file: string, text: string, read: (root: Node, isJava: boolean) => T): T {
  const isJava = file.endsWith('.java');
  const parser = new Parser();
  parser.setLanguage(isJava ? java! : /\.[jt]sx$/.test(file) ? tsx! : typescript!);
  const tree = parser.parse(text)!;
  try {
    return read(tree.rootNode, isJava);
  } finally {
    tree.delete();
    parser.delete();
  }
}
