import type { Node } from 'web-tree-sitter';
import { readTree } from './source.js';

export interface FunctionSize {
  name: string;
  line: number;
  /** 循環的複雑度。 */
  complexity: number;
  /** 空行とコメントだけの行を除いた行数。 */
  lines: number;
}

const FUNCTION = new Set([
  'function_declaration', 'generator_function_declaration', 'function_expression', 'generator_function', 'arrow_function', 'method_definition',
  'method_declaration', 'constructor_declaration', 'compact_constructor_declaration',
]);
const DECISION = new Set([
  'if_statement', 'for_statement', 'for_in_statement', 'enhanced_for_statement', 'while_statement', 'do_statement',
  'switch_case', 'catch_clause', 'ternary_expression',
]);

/** 内側の関数は別に数え、外側には含めない。Java のラムダは、書かれているメソッドに含める。 */
export function measureFunctions(file: string, text: string): FunctionSize[] {
  const isVue = file.endsWith('.vue');
  return readTree(isVue ? `${file}.ts` : file, isVue ? scriptOf(text) : text, (root) => {
    const found: FunctionSize[] = [];
    interface Open { complexity: number; rows: Set<number> }
    const visit = (node: Node, open: Open | undefined): void => {
      if (node.type.endsWith('comment')) return;
      if (FUNCTION.has(node.type) && node.childForFieldName('body')) {
        const own: Open = { complexity: 1, rows: new Set() };
        for (const child of node.children) if (child) visit(child, own);
        found.push({ name: nameOf(node), line: node.startPosition.row + 1, complexity: own.complexity, lines: own.rows.size });
        return;
      }
      if (open && isDecision(node)) open.complexity++;
      if (node.childCount === 0) {
        for (let row = node.startPosition.row; row <= node.endPosition.row; row++) open?.rows.add(row);
        return;
      }
      for (const child of node.children) if (child) visit(child, open);
    };
    visit(root, undefined);
    return found;
  });
}

function isDecision(node: Node): boolean {
  if (DECISION.has(node.type)) return true;
  if (node.type === 'switch_label') return !node.text.startsWith('default');
  return node.type === 'binary_expression' && /^(&&|\|\||\?\?)$/.test(node.childForFieldName('operator')?.type ?? '');
}

function nameOf(node: Node): string {
  const holder = node.parent?.type === 'variable_declarator' || node.parent?.type === 'public_field_definition' ? node.parent : undefined;
  return (node.childForFieldName('name') ?? holder?.childForFieldName('name'))?.text ?? '(名前なし)';
}

/** 行番号を保つため、script の外側を空行にする。 */
function scriptOf(text: string): string {
  let result = '';
  let at = 0;
  for (const block of text.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script>/g)) {
    const start = block.index + block[1]!.length;
    result += blank(text.slice(at, start)) + block[2]!;
    at = start + block[2]!.length;
  }
  return result + blank(text.slice(at));
}

function blank(text: string): string {
  return text.replace(/[^\n]/g, '');
}
