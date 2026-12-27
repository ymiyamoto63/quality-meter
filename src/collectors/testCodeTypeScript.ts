import type { Node } from 'web-tree-sitter';
import {
  comparesItself, conditionally, contains, flat, inSequence, isLiteral, isLooseCondition, lineOf, named, type Assertion, type Strength, type TestCase, type TestFile,
} from './testCode.js';

const TEST = new Set(['test', 'it', 'xit', 'xtest', 'fit']);
const GROUP = new Set(['describe', 'suite', 'xdescribe', 'fdescribe']);
const ALIAS: Record<string, string> = { xit: 'skip', xtest: 'skip', xdescribe: 'skip', fit: 'only', fdescribe: 'only' };
const MARKER = new Set(['skip', 'todo', 'fails', 'fail', 'fixme', 'only', 'skipIf', 'runIf']);
const HOOK = new Set(['beforeEach', 'afterEach', 'beforeAll', 'afterAll']);
const NOT_DEFINITION = new Set(['beforeEach', 'afterEach', 'beforeAll', 'afterAll', 'use', 'extend', 'step', 'info', 'expect']);
const EXPECT = /^(expect(\.(soft|poll|element))?|expectTypeOf)$/;
const WEAK = new Set(['toBeTruthy', 'toBeFalsy', 'toBeDefined', 'toHaveBeenCalled', 'toBeInstanceOf', 'toBeTypeOf', 'toBeAttached', 'ok', 'exist']);
const PARTIAL = /^(toBe(Visible|Hidden)$|toContain|toMatch|toBeGreater|toBeLess|toBeCloseTo|toHaveProperty$|toMatch.*Snapshot|toHaveBeenCalledTimes$|include|match)/;
const LOOSE_VALUE = /\bexpect\.(any|anything|objectContaining|arrayContaining|stringContaining|stringMatching|closeTo)\b/;
const FUNCTION = new Set(['arrow_function', 'function_expression', 'function']);

type Functions = Map<string, Node>;
/** ファイルの中の、配列を持つ定数。 */
type Tables = Map<string, Node>;
interface Definition { group: boolean; title: string; body?: Node; markers: string[]; cases?: TestCase['cases'] }

export function readTypeScript(root: Node): Omit<TestFile, 'broken'> {
  const functions = localFunctions(root);
  const tables = localTables(root);
  const tests: TestCase[] = [];
  const visit = (node: Node, names: string[], outer: string[], shared: Assertion[]): void => {
    const def = definition(node, tables);
    if (!def) {
      for (const child of named(node)) visit(child, names, outer, shared);
      return;
    }
    const path = [...names, def.title];
    const markers = [...outer, ...def.markers, ...(def.body ? skipCalls(def.body) : [])];
    if (def.group) {
      if (def.body) visit(def.body, path, markers, [...shared, ...hookAssertions(def.body, functions)]);
      return;
    }
    tests.push({
      name: path.join(' > '),
      line: lineOf(node),
      markers,
      assertions: def.body ? assertionsIn(def.body, functions, new Set()) : [],
      shared,
      cases: def.cases,
      body: flat(def.body),
    });
  };
  visit(root, [], skipCalls(root), hookAssertions(root, functions));
  const mocks = calls(root).filter((c) => /^(vi|jest)\.(mock|doMock|stubGlobal)$/.test(flat(c.childForFieldName('function'))));
  return { tests, mocks: mocks.map((m) => `${flat(m.childForFieldName('function'))}(${flat(args(m)[0])})`) };
}

function calls(root: Node): Node[] {
  return root.descendantsOfType('call_expression').filter((n): n is Node => n !== null);
}

function args(call: Node | undefined): Node[] {
  const node = call?.childForFieldName('arguments');
  return node?.type === 'template_string' ? [node] : named(node);
}

/** test.skipIf(x)('名前', ...) のような呼び出しを、根元の名前、途中のメンバー、途中の呼び出しに分ける。 */
function unfold(callee: Node | null): { root: string; members: string[]; inner: Node[] } {
  const members: string[] = [];
  const inner: Node[] = [];
  let node = callee;
  while (node) {
    if (node.type === 'member_expression') {
      members.unshift(node.childForFieldName('property')?.text ?? '');
      node = node.childForFieldName('object');
    } else if (node.type === 'call_expression') {
      inner.unshift(node);
      node = node.childForFieldName('function');
    } else break;
  }
  return { root: node?.type === 'identifier' ? node.text : '', members, inner };
}

function definition(node: Node, tables: Tables = new Map()): Definition | undefined {
  if (node.type !== 'call_expression') return undefined;
  const { root, members, inner } = unfold(node.childForFieldName('function'));
  if (!TEST.has(root) && !GROUP.has(root)) return undefined;
  if (members.some((m) => NOT_DEFINITION.has(m))) return undefined;

  const [title, ...rest] = args(node);
  const body = rest.find((a) => FUNCTION.has(a.type)) ?? rest.find((a) => a.type === 'identifier');
  const isTodo = members.includes('todo') || (rest.length === 0 && title?.type === 'string');
  if (!title || (!body && !isTodo) || FUNCTION.has(title.type)) return undefined;

  const markers = members.filter((m) => MARKER.has(m)).map((m) => {
    const condition = m === 'skipIf' || m === 'runIf' ? inner.find((c) => flat(c.childForFieldName('function')).endsWith(m)) : undefined;
    return condition ? `${m}(${args(condition).map(flat).join(', ')})` : m;
  });
  if (ALIAS[root]) markers.push(ALIAS[root]);
  if (isTodo && !members.includes('todo')) markers.push('todo');
  for (const option of rest.filter((a) => a.type === 'object')) {
    for (const pair of named(option)) {
      const key = pair.childForFieldName('key')?.text ?? '';
      if (MARKER.has(key) && pair.childForFieldName('value')?.text !== 'false') markers.push(key);
    }
  }
  const table = inner.find((c) => /\.(each|for)$/.test(flat(c.childForFieldName('function'))));
  return {
    group: GROUP.has(root) || members.includes('describe'),
    title: title.type === 'string' ? title.text.slice(1, -1) : flat(title),
    body,
    markers,
    cases: table && casesOf(args(table)[0], tables),
  };
}

function casesOf(source: Node | undefined, tables: Tables): TestCase['cases'] {
  const table = source?.type === 'identifier' ? tables.get(source.text) : withoutType(source);
  if (table?.type === 'array') return named(table).some((n) => n.type === 'spread_element') ? 'unknown' : named(table).map(flat);
  // 1 行目は見出し
  if (table?.type === 'template_string') return table.text.split('\n').filter((l) => /\$\{/.test(l)).map((l) => l.trim());
  return 'unknown';
}

/** as const や satisfies を外す。 */
function withoutType(node: Node | null | undefined): Node | undefined {
  return node && /^(as|satisfies)_expression$/.test(node.type) ? withoutType(named(node)[0]) : node ?? undefined;
}

function localTables(root: Node): Tables {
  const tables: Tables = new Map();
  for (const node of root.descendantsOfType('variable_declarator')) {
    const value = withoutType(node?.childForFieldName('value'));
    const name = node?.childForFieldName('name')?.text;
    if (name && value?.type === 'array') tables.set(name, value);
  }
  return tables;
}

/** テストや describe の中に書かれた test.skip(条件, 理由) や ctx.skip()。内側のテストのものは含めない。 */
function skipCalls(scope: Node): string[] {
  const context = named(scope.childForFieldName('parameters')).map((p) => p.text).join(' ');
  const found: string[] = [];
  const visit = (node: Node): void => {
    if (definition(node)) return;
    if (node.type === 'call_expression') {
      const { root, members } = unfold(node.childForFieldName('function'));
      const last = members.at(-1) ?? root;
      const fromContext = root !== '' && new RegExp(`(^|[^\\w$])${root.replace(/\$/g, '\\$')}([^\\w$]|$)`).test(context);
      if (['skip', 'fixme', 'fail'].includes(last) && (members.length > 0 ? TEST.has(root) || fromContext : fromContext)) {
        found.push(`${last}(${args(node).map(flat).join(', ')})`);
      }
    }
    for (const child of named(node)) visit(child);
  };
  for (const child of named(scope)) visit(child);
  return found;
}

/** その範囲に直接書かれた beforeEach などの検証は、テストのたびに実行される。 */
function hookAssertions(scope: Node, functions: Functions): Assertion[] {
  const isHook = (node: Node): boolean => {
    const { root, members } = unfold(node.childForFieldName('function'));
    return members.length === 0 ? HOOK.has(root) : TEST.has(root) && HOOK.has(members.at(-1)!);
  };
  const block = FUNCTION.has(scope.type) ? scope.childForFieldName('body') : scope;
  return named(block)
    .flatMap((statement) => (statement.type === 'expression_statement' ? named(statement) : []))
    .filter((node) => node.type === 'call_expression' && isHook(node))
    .flatMap((node) => args(node).flatMap((a) => assertionsIn(a, functions, new Set())));
}

function localFunctions(root: Node): Functions {
  const functions: Functions = new Map();
  for (const node of root.descendantsOfType(['function_declaration', 'variable_declarator'])) {
    const body = node?.type === 'variable_declarator' ? node.childForFieldName('value') : node;
    const name = node?.childForFieldName('name')?.text;
    if (name && body && (FUNCTION.has(body.type) || body.type === 'function_declaration')) functions.set(name, body);
  }
  return functions;
}

function assertionsIn(node: Node, functions: Functions, seen: Set<string>): Assertion[] {
  const read = (n: Node) => assertionsIn(n, functions, seen);
  if (node.type === 'statement_block') return inSequence(named(node), read);
  if (node.type === 'if_statement' || node.type === 'ternary_expression') {
    const condition = node.childForFieldName('condition');
    return named(node).flatMap((n) => (n.id === condition?.id ? read(n) : conditionally(read(n))));
  }
  if (node.type === 'switch_body') return conditionally(named(node).flatMap(read));
  if (node.type === 'try_statement') {
    const body = node.childForFieldName('body');
    const handler = node.childForFieldName('handler');
    // 検証の失敗を受け取って、そのまま続ける catch
    if (handler && !contains(handler, 'throw_statement') && read(handler).length === 0) {
      return named(node).filter((n) => n.id !== body?.id).flatMap(read);
    }
  }
  // it('名前', check) のように、関数を名前で渡した場合
  const helper = node.type === 'identifier' ? node.text : node.type === 'call_expression' ? flat(node.childForFieldName('function')) : '';
  const own: Assertion[] = [];
  if (functions.has(helper) && !seen.has(helper) && (node.type === 'call_expression' || node.parent?.type === 'arguments')) {
    own.push(...assertionsIn(functions.get(helper)!, functions, new Set([...seen, helper])).map((a) => ({ ...a, helper })));
    if (node.type === 'identifier') return own;
  }
  const chain = expectChain(node);
  if (chain) return [...own, ...chain.assertion, ...chain.rest.flatMap((n) => assertionsIn(n, functions, seen))];

  if (node.type === 'call_expression' && !functions.has(helper)) {
    const { root, members } = unfold(node.childForFieldName('function'));
    const [actual, expected] = args(node);
    if (root === 'assert' && !isLiteral(actual)) {
      const matcher = members.at(-1) ?? 'ok';
      own.push({ subject: flat(actual), matcher: `assert.${matcher}`, expected: flat(expected), strength: WEAK.has(matcher) ? 0 : 2 });
    } else if (members.at(-1) === 'expect' && !TEST.has(root)) {
      own.push({ subject: root, matcher: 'expect', expected: args(node).map(flat).join(', '), strength: 2 });
    }
  }
  return [...own, ...named(node).flatMap((n) => assertionsIn(n, functions, seen))];
}

/** expect(値).not.toBe(期待値) の全体。rest は、内側に検証がありうる部分。 */
function expectChain(node: Node): { assertion: Assertion[]; rest: Node[] } | undefined {
  if (node.type !== 'call_expression' && node.type !== 'member_expression') return undefined;
  const callArgs = node.type === 'call_expression' ? args(node) : [];
  const members: string[] = [];
  let at: Node | null = node.type === 'call_expression' ? node.childForFieldName('function') : node;
  while (at) {
    if (at.type === 'member_expression') {
      members.unshift(at.childForFieldName('property')?.text ?? '');
      at = at.childForFieldName('object');
    } else if (at.type === 'call_expression' && !EXPECT.test(flat(at.childForFieldName('function')))) {
      at = at.childForFieldName('function');
    } else break;
  }
  if (at?.type !== 'call_expression' || members.length === 0) return undefined;
  const actual = args(at)[0];
  const rest = [...args(at), ...callArgs];
  if (isLiteral(actual)) return { assertion: [], rest };
  const matcher = members.at(-1)!;
  const negated = members.includes('not');
  const expected = callArgs.map(flat).join(', ');
  if (!negated && /^to(Be|Equal|StrictEqual)$/.test(matcher) && comparesItself(flat(actual), expected)) return { assertion: [], rest };
  return {
    assertion: [{ subject: flat(actual), matcher: `${negated ? 'not.' : ''}${matcher}`, expected, strength: strengthOf(matcher, negated, expected, actual), ...valuesOf(callArgs) }],
    rest,
  };
}

/** toEqual([1, 2]) や toEqual({ a: 1, b: 2 }) は、並べた値の数だけ確かめている。 */
function valuesOf([expected]: Node[]): Pick<Assertion, 'values'> {
  const values = expected && /^(array|object)$/.test(expected.type) ? named(expected).length : 1;
  return values > 1 ? { values } : {};
}

function strengthOf(matcher: string, negated: boolean, expected: string, actual: Node | undefined): Strength {
  if (WEAK.has(matcher) || (negated && expected !== '')) return 0;
  // toHaveCount(0) は「ない」ことだけを確かめる。toBeHidden と同じ強さとみなす
  if (matcher === 'toHaveCount' && expected === '0') return 1;
  if (PARTIAL.test(matcher) || LOOSE_VALUE.test(expected) || isLooseCondition(actual)) return 1;
  return /^toThrow/.test(matcher) && expected === '' ? 1 : 2;
}
