import type { Node } from 'web-tree-sitter';
import { flat, isLiteral, isLooseCondition, lineOf, named, type Assertion, type Strength, type TestCase, type TestFile } from './testCode.js';

const TEST = new Set(['Test', 'ParameterizedTest', 'RepeatedTest', 'TestFactory', 'TestTemplate', 'ArchTest', 'Property', 'Example']);
const MARKER = /^(Disabled|Enabled|Ignore$|ArchIgnore$)/;
const HOOK = /^(Before|After)(Each|All)?$/;
const MOCK = /^(MockitoBean|MockitoSpyBean|MockBean|SpyBean|Mock|Spy)$/;
const SOURCE = /^(ValueSource|CsvSource|EnumSource)$/;
const TYPES = ['class_declaration', 'record_declaration', 'enum_declaration', 'interface_declaration'];
const FLUENT = /^(assertThat|then$)/;
/** AssertJ で、検証ではなく対象の選択や説明をする呼び出し。 */
const MODIFIER = /^(as|describedAs|with(FailMessage|Strict|Equals|Comparator|Representation)\w*|overriding\w*|using\w*|ignoring\w*|extracting\w*|filteredOn\w*|asInstanceOf|asString|first|last|element|elements|singleElement|map|flatMap|size|and|not|cause|rootCause|message|actual|satisfiesAnyOf)$/;
const ASSERTION = /^(assert|verify|expect|andExpect|fail$)/;
const WEAK = /^(isNotNull|isNotEqualTo|isNotSameAs|isNotEmpty|isPresent|isInstanceOf\w*|isNotZero|doesNotThrowAnyException|assertNotNull|assertNotEquals|assertNotSame|assertDoesNotThrow|assertInstanceOf)$/;
const PARTIAL = /^(contains(?!Exactly|Only|Entry$|Entries)\w*|doesNotContain\w*|startsWith|endsWith|matches|isGreaterThan\w*|isLessThan\w*|isBetween|isStrictlyBetween|isPositive|isNegative|isNotNegative|isNotPositive|isNotBlank|isCloseTo\w*|hasSize\w+|satisfies\w*|(is|has)\w*Containing\w*|is[1-5]xx\w*|assertTrue|assertFalse)$/;
/** Mockito と Hamcrest の緩い照合。対象アプリ自身の同じ名前のメソッドは含めない。 */
const LOOSE_VALUE = /(?<![\w.])((Argument)?Matchers\.|Mockito\.)?(any\w*|notNull|isNotNull|notNullValue|not|containsString|startsWith|greaterThan\w*|lessThan\w*|atLeast\w*|atMost\w*)\(/;
const BROAD_EXCEPTION = /^(Exception|RuntimeException|Throwable|Error)\.class$/;

/** 同じ名前のメソッド(オーバーロード)をすべて持つ。 */
type Methods = Map<string, Node[]>;
interface Call { name: string; args: Node[]; object: Node | null }

export function readJava(root: Node): Omit<TestFile, 'broken'> {
  const methods: Methods = new Map();
  for (const m of root.descendantsOfType('method_declaration')) {
    if (m && !annotations(m).some((a) => TEST.has(a.name))) {
      const name = m.childForFieldName('name')!.text;
      methods.set(name, [...(methods.get(name) ?? []), m]);
    }
  }
  const tests: TestCase[] = [];
  const visit = (node: Node, names: string[], outer: string[], shared: Assertion[]): void => {
    if (TYPES.includes(node.type)) {
      const path = [...names, node.childForFieldName('name')!.text];
      const markers = [...outer, ...markersOf(node)];
      const members = named(node.childForFieldName('body'));
      // 前後の処理の検証は、テストのたびに実行される
      const hooks = members.filter((m) => m.type === 'method_declaration' && annotations(m).some((a) => HOOK.test(a.name)));
      const inherited = [...shared, ...hooks.flatMap((h) => assertionsIn(h.childForFieldName('body') ?? h, methods, new Set([h.id])))];
      for (const child of members) visit(child, path, markers, inherited);
      return;
    }
    if (node.type !== 'method_declaration' && node.type !== 'field_declaration') return;
    const attached = annotations(node);
    if (!attached.some((a) => TEST.has(a.name))) return;
    const isField = node.type === 'field_declaration';
    const declared = isField ? node.childForFieldName('declarator')! : node;
    const body = isField ? declared.childForFieldName('value') : node.childForFieldName('body');
    const name = declared.childForFieldName('name')!.text;
    const isRule = attached.some((a) => a.name === 'ArchTest');
    tests.push({
      name: [...names, name].join(' > '),
      line: lineOf(declared),
      markers: [...outer, ...markersOf(node), ...(body ? assumptions(body) : [])],
      assertions: isRule
        ? [{ subject: name, matcher: 'ArchTest', expected: flat(body), strength: 2 }]
        : body ? assertionsIn(body, methods, new Set([node.id])) : [],
      shared,
      cases: countCases(attached),
      body: flat(body),
    });
  };
  for (const child of named(root)) visit(child, [], [], []);

  const mocks = root.descendantsOfType(['field_declaration', 'formal_parameter']).flatMap((n) =>
    n ? annotations(n).filter((a) => MOCK.test(a.name)).map((a) => `@${a.name} ${flat(n.childForFieldName('type'))}`) : [],
  );
  const created = root.descendantsOfType('method_invocation').flatMap((n) =>
    n && /^(mock|spy|mockStatic|mockConstruction)$/.test(n.childForFieldName('name')?.text ?? '') ? [flat(n)] : [],
  );
  return { tests, mocks: [...mocks, ...created] };
}

function annotations(node: Node): { name: string; node: Node }[] {
  return named(named(node).find((n) => n.type === 'modifiers'))
    .filter((n) => n.type.endsWith('annotation'))
    .map((n) => ({ name: n.childForFieldName('name')!.text.split('.').at(-1)!, node: n }));
}

function markersOf(node: Node): string[] {
  return annotations(node).filter((a) => MARKER.test(a.name)).map((a) => flat(a.node));
}

function assumptions(body: Node): string[] {
  return body.descendantsOfType('method_invocation').flatMap((n) => {
    const name = n?.childForFieldName('name')?.text ?? '';
    return /^(assume\w*|assumingThat)$/.test(name) || (name === 'abort' && /^(Assumptions)?$/.test(flat(n!.childForFieldName('object')))) ? [flat(n)] : [];
  });
}

function countCases(attached: { name: string; node: Node }[]): number | undefined {
  const sources = attached.filter((a) => SOURCE.test(a.name));
  if (sources.length === 0) return undefined;
  return sources.reduce((sum, { node }) => {
    const list = node.descendantsOfType('element_value_array_initializer')[0];
    if (list) return sum + named(list).length;
    const text = node.text;
    return sum + (text.includes('"""') ? text.split('\n').filter((l) => l.trim() !== '').length - 2 : 1);
  }, 0);
}

function assertionsIn(node: Node, methods: Methods, seen: Set<number>): Assertion[] {
  if (node.type !== 'method_invocation') return named(node).flatMap((n) => assertionsIn(n, methods, seen));

  const chain: Call[] = [];
  let at: Node | null = node;
  while (at?.type === 'method_invocation') {
    chain.unshift({ name: at.childForFieldName('name')!.text, args: named(at.childForFieldName('arguments')), object: at.childForFieldName('object') });
    at = at.childForFieldName('object');
  }
  const [first, ...later] = chain as [Call, ...Call[]];
  const nested = [...(at ? [at] : []), ...chain.flatMap((c) => c.args)].flatMap((n) => assertionsIn(n, methods, seen));

  const isLocal = methods.has(first.name) && (first.object === null || first.object.type === 'this');
  if (isLocal) {
    return [...called(first, methods, seen), ...nested];
  }
  if (FLUENT.test(first.name) && first.args.length < 2) {
    // satisfies(x -> assertThat(x)...) は、内側の検証だけを数える
    const own = nested.length > 0 ? later.filter((c) => !/satisf/i.test(c.name)) : later;
    return [...fluent(first, own), ...nested];
  }
  return [...chain.filter((c) => ASSERTION.test(c.name)).flatMap((c) => single(c, node)), ...nested];
}

/** 呼ばれたメソッドの中の検証。引数の数で決まらないときは、検証が最も少ないものとみなす。 */
function called(call: Call, methods: Methods, seen: Set<number>): Assertion[] {
  const all = methods.get(call.name)!;
  const sameCount = all.filter((m) => named(m.childForFieldName('parameters')).length === call.args.length);
  return (sameCount.length > 0 ? sameCount : all)
    .map((m) => (seen.has(m.id) ? [] : assertionsIn(m.childForFieldName('body') ?? m, methods, new Set([...seen, m.id]))))
    .reduce((least, found) => (found.length < least.length ? found : least));
}

function fluent(first: Call, later: Call[]): Assertion[] {
  const actual = first.args[0];
  if (isLiteral(actual)) return [];
  return later
    .filter((c) => !MODIFIER.test(c.name))
    .map((c) => {
      const expected = c.args.map(flat).join(', ');
      return { subject: flat(actual), matcher: c.name, expected, strength: strengthOf(c.name, expected, actual) };
    });
}

function single(call: Call, whole: Node): Assertion[] {
  const [a, b] = call.args;
  if (call.name.startsWith('andExpect')) {
    // andExpect(status().isOk()) は、status() を対象、isOk を検証とみなす
    return call.args.map((arg) => {
      const matcher = arg.type === 'method_invocation' ? arg.childForFieldName('name')!.text : 'andExpect';
      const expected = arg.type === 'method_invocation' ? flat(arg.childForFieldName('arguments')) : flat(arg);
      return { subject: flat(arg.childForFieldName('object')), matcher, expected, strength: strengthOf(matcher, expected, undefined) };
    });
  }
  if (call.name === 'verify') {
    const text = flat(whole);
    return [{ subject: flat(a), matcher: 'verify', expected: text, strength: LOOSE_VALUE.test(text) ? 1 : 2 }];
  }
  if (call.name === 'assertThat') {
    if (isLiteral(a)) return [];
    const loose = LOOSE_VALUE.test(flat(b));
    return [{ subject: flat(a), matcher: 'assertThat', expected: flat(b), strength: /\b(notNullValue|not|any\w*)\(/.test(flat(b)) ? 0 : loose ? 1 : 2 }];
  }
  if (/^assertThrows/.test(call.name)) {
    return [{ subject: flat(b), matcher: call.name, expected: flat(a), strength: BROAD_EXCEPTION.test(flat(a)) ? 1 : 2 }];
  }
  const compares = /^assert(Not)?(Equals|Same|\w*Equals|LinesMatch|InstanceOf)$/.test(call.name);
  const [subject, expected] = compares ? [b, a] : [a, undefined];
  if (isLiteral(subject) && (!compares || isLiteral(expected))) return [];
  return [{ subject: flat(subject), matcher: call.name, expected: flat(expected), strength: strengthOf(call.name, flat(expected), undefined) }];
}

function strengthOf(matcher: string, expected: string, actual: Node | undefined): Strength {
  if (WEAK.test(matcher)) return 0;
  return PARTIAL.test(matcher) || LOOSE_VALUE.test(expected) || BROAD_EXCEPTION.test(expected) || isLooseCondition(actual) ? 1 : 2;
}
