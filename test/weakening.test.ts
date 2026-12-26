import { describe, expect, test } from 'vitest';
import { parseTestCode } from '../src/collectors/testCode.js';
import { exemptWith } from '../src/exceptions.js';
import { judgeTestWeakening, type Snapshot } from '../src/gates/testWeakening.js';

const snapshot = (files: Record<string, string>): Snapshot => {
  const s: Snapshot = { tests: [], mocks: new Map(), exclusions: new Map() };
  for (const [file, text] of Object.entries(files)) {
    const { tests, mocks, broken } = parseTestCode(file, text);
    expect(broken).toBe(false);
    s.tests.push(...tests.map((t) => ({ ...t, file })));
    s.mocks.set(file, mocks);
  }
  return s;
};
const judge = (before: Record<string, string>, after: Record<string, string>) =>
  judgeTestWeakening('p', 0, snapshot(before), snapshot(after), (f) => f, exemptWith([]));
const rules = (file: string, before: string, after: string) =>
  judge({ [file]: before }, { [file]: after }).findings.map((f) => f.rule);

describe('TypeScript', () => {
  const ts = (before: string, after: string) => rules('a.spec.ts', before, after);
  const t = (body: string) => `test('t', async () => { ${body} });`;

  test.each([
    ['テストの削除', `${t('expect(a).toBe(1);')} test('u', () => { login(); expect(menu()).toBe(2); });`, t('expect(a).toBe(1);'), ['testRemoved']],
    ['コメントアウト', t('expect(a).toBe(1);'), `// ${t('expect(a).toBe(1);')}`, ['testRemoved']],
    ['skip', t('expect(a).toBe(1);'), "test.skip('t', async () => { expect(a).toBe(1); });", ['testDisabled']],
    ['xit', "it('t', () => { expect(a).toBe(1); });", "xit('t', () => { expect(a).toBe(1); });", ['testDisabled']],
    ['外側の describe の skip', `describe('d', () => { ${t('expect(a).toBe(1);')} });`, `describe.skip('d', () => { ${t('expect(a).toBe(1);')} });`, ['testDisabled']],
    ['条件付きの skip', t('expect(a).toBe(1);'), "test.skipIf(ci)('t', async () => { expect(a).toBe(1); });", ['testDisabled']],
    ['オプションの skip', t('expect(a).toBe(1);'), "test('t', { skip: true }, async () => { expect(a).toBe(1); });", ['testDisabled']],
    ['本文の中の skip', t('expect(a).toBe(1);'), t('test.skip(); expect(a).toBe(1);'), ['testDisabled']],
    ['ctx.skip', "test('t', (ctx) => { expect(a).toBe(1); });", "test('t', (ctx) => { ctx.skip(); expect(a).toBe(1); });", ['testDisabled']],
    ['ファイル全体の skip', t('expect(a).toBe(1);'), `test.skip(true, 'x'); ${t('expect(a).toBe(1);')}`, ['testDisabled']],
    ['新しいテストの only', t('expect(a).toBe(1);'), `${t('expect(a).toBe(1);')} test.only('new', () => { open(); close(); });`, ['testDisabled']],
    ['検証の減少', t('expect(a).toBe(1); expect(b).toBe(2);'), t('expect(a).toBe(1);'), ['assertionRemoved']],
    ['固定値の検証への置き換え', t('expect(a).toBe(1);'), t('expect(true).toBe(true);'), ['assertionRemoved']],
    ['呼び出しのない expect', t('expect(a).toBe(1);'), t('expect(a);'), ['assertionRemoved']],
    ['toBe から toBeTruthy', t('expect(a).toBe(1);'), t('expect(a).toBeTruthy();'), ['assertionWeakened']],
    ['変数名も変えた緩和', t('expect(a).toBe(1);'), t('expect(x).toBeDefined();'), ['assertionWeakened']],
    ['否定への変更', t('expect(a).toBe(1);'), t('expect(a).not.toBe(2);'), ['assertionWeakened']],
    ['任意の値', t('expect(a).toEqual({ n: 1 });'), t('expect(a).toEqual({ n: expect.any(Number) });'), ['assertionWeakened']],
    ['例外の内容の省略', t("expect(f).toThrow('x');"), t('expect(f).toThrow();'), ['assertionWeakened']],
    ['スナップショット', t('await expect(a).resolves.toEqual(1);'), t('await expect(a).resolves.toMatchSnapshot();'), ['assertionWeakened']],
    ['入力の減少', "test.each([1, 2])('t', (n) => { expect(f(n)).toBe(1); });", "test.each([1])('t', (n) => { expect(f(n)).toBe(1); });", ['caseRemoved']],
    ['beforeEach の検証の削除', `test.beforeEach(async () => { expect(a).toBe(1); }); ${t('expect(b).toBe(2);')}`, `test.beforeEach(async () => { go(); }); ${t('expect(b).toBe(2);')}`, ['assertionRemoved']],
    ['文言の一致から表示だけへ', t("await expect(a).toHaveText('x');"), t('await expect(a).toBeVisible();'), ['assertionWeakened']],
    ['共通関数の中の検証の減少', `const ok = (v) => { expect(v).toBe(1); expect(v.x).toBe(2); }; ${t('ok(a);')}`, `const ok = (v) => { expect(v).toBe(1); }; ${t('ok(a);')}`, ['assertionRemoved']],
  ])('検知する: %s', (_, before, after, expected) => expect(ts(before, after)).toEqual(expected));

  test.each([
    ['検証の追加', t('expect(a).toBe(1);'), t('expect(a).toBe(1); expect(b).toBe(2);')],
    ['検証の強化', t('expect(a).toBeTruthy();'), t('expect(a).toBe(1);')],
    ['テストの改名', "test('old', () => { const r = calc(1, 2); expect(r).toBe(3); });", "test('new', () => { const r = calc(1, 2); expect(r).toBe(3); });"],
    ['describe で囲む', t('expect(a).toBe(1);'), `describe('d', () => { ${t('expect(a).toBe(1);')} });`],
    ['検証の順序の入れ替え', t('expect(a).toBe(1); expect(b).toBeDefined();'), t('expect(b).toBeDefined(); expect(a).toBe(1);')],
    ['共通関数への切り出し', t('expect(a).toBe(1); expect(b).toBe(2);'), `function ok() { expect(a).toBe(1); expect(b).toBe(2); } ${t('ok();')}`],
    ['beforeEach への移動', t('expect(a).toBe(1); expect(b).toBe(2);'), `beforeEach(() => { expect(a).toBe(1); }); ${t('expect(b).toBe(2);')}`],
    ['表示の確認から文言の確認へ', t("await expect(page.getByText('x')).toBeVisible();"), t("await expect(menu(page)).toContainText('x');")],
    ['ないことの確認からあることの確認へ', t("await expect(page.getByRole('link')).toHaveCount(0);"), t("await expect(page.getByText('x')).toBeVisible();")],
    ['無関係な skip の呼び出し', t('expect(a).toBe(1);'), t('stream.skip(5); expect(a).toBe(1);')],
    ['新しいテストの skip', t('expect(a).toBe(1);'), `${t('expect(a).toBe(1);')} test.skip('later', () => { x(); });`],
  ])('検知しない: %s', (_, before, after) => expect(ts(before, after)).toEqual([]));

  test('ファイルをまたぐ移動は、削除とみなさない', () => {
    expect(judge({ 'a.spec.ts': t('expect(a).toBe(1);') }, { 'a.spec.ts': '', 'b.spec.ts': t('expect(a).toBe(1);') }).status).toBe('pass');
  });
  test('期待値の変更とモックの追加は、合否に数えずに知らせる', () => {
    const result = judge({ 'a.spec.ts': t('expect(a).toBe(1);') }, { 'a.spec.ts': `vi.mock('./api'); ${t('expect(a).toBe(2);')}` });
    expect(result.status).toBe('pass');
    expect(result.notices!.map((n) => n.message)).toEqual([
      '期待する内容が変わりました(toBe(1) から toBe(2)): t', "モックが増えました: vi.mock('./api')",
    ]);
  });
});

describe('Java', () => {
  const java = (before: string, after: string) => rules('T.java', `class T { ${before} }`, `class T { ${after} }`);
  const t = (body: string) => `@Test void t() { ${body} }`;

  test.each([
    ['@Disabled', t('assertThat(a).isEqualTo(1);'), `@Disabled("後で") ${t('assertThat(a).isEqualTo(1);')}`, ['testDisabled']],
    ['@Test を外す', t('assertThat(a).isEqualTo(1);'), 'void t() { assertThat(a).isEqualTo(1); }', ['testRemoved']],
    ['前提条件による中断', t('assertThat(a).isEqualTo(1);'), t('assumeTrue(false); assertThat(a).isEqualTo(1);'), ['testDisabled']],
    ['連なる検証の減少', t('assertThat(a).isEqualTo(1).isPositive();'), t('assertThat(a).isEqualTo(1);'), ['assertionRemoved']],
    ['検証メソッドのない assertThat', t('assertThat(a).isEqualTo(1);'), t('assertThat(a);'), ['assertionRemoved']],
    ['isEqualTo から isNotNull', t('assertThat(a).isEqualTo(1);'), t('assertThat(a).isNotNull();'), ['assertionWeakened']],
    ['assertEquals から assertTrue', t('assertEquals(1, a);'), t('assertTrue(a > 0);'), ['assertionWeakened']],
    ['例外の型の一般化', t('assertThrows(FooException.class, () -> f());'), t('assertThrows(Exception.class, () -> f());'), ['assertionWeakened']],
    ['MockMvc の検証の減少', t('mvc.perform(get("/")).andExpect(status().isOk()).andExpect(content().string("x"));'), t('mvc.perform(get("/")).andExpect(status().isOk());'), ['assertionRemoved']],
    ['Mockito の引数', t('verify(m).save(order);'), t('verify(m).save(any());'), ['assertionWeakened']],
    ['入力の減少', '@ParameterizedTest @ValueSource(ints = {1, 2}) void t(int n) { assertThat(f(n)).isTrue(); }', '@ParameterizedTest @ValueSource(ints = {1}) void t(int n) { assertThat(f(n)).isTrue(); }', ['caseRemoved']],
    ['@BeforeEach の検証の削除', `@BeforeEach void up() { assertThat(a).isEqualTo(1); } ${t('go();')}`, `@BeforeEach void up() { go(); } ${t('go();')}`, ['assertionRemoved']],
    ['アーキテクチャ規則の削除', '@ArchTest static final ArchRule r = classes().should().bePublic();', '', ['testRemoved']],
  ])('検知する: %s', (_, before, after, expected) => expect(java(before, after)).toEqual(expected));

  test('クラスの @Disabled は、中のテストすべてに及ぶ', () => {
    expect(rules('T.java', `class T { ${t('f();')} }`, `@Disabled class T { ${t('f();')} }`)).toEqual(['testDisabled']);
  });
  test.each([
    ['satisfies への書き直し', t('assertThat(a).containsExactly(1);'), t('assertThat(a).satisfies(x -> assertThat(x.n()).isEqualTo(1));')],
    ['対象アプリの atMost', t('assertThat(a).isEqualTo(Limit.of(2));'), t('assertThat(a).isEqualTo(Limit.atMost(2));')],
    ['@BeforeEach への移動', t('assertThat(a).isEqualTo(1); assertThat(b).isEqualTo(2);'), `@BeforeEach void up() { assertThat(a).isEqualTo(1); } ${t('assertThat(b).isEqualTo(2);')}`],
    ['引数の違う同名メソッドの追加', `${t('ok();')} void ok() { assertThat(a).isEqualTo(1); }`, `${t('ok();')} void ok() { ok(1); assertThat(a).isEqualTo(1); } void ok(int n) { go(n); }`],
    ['順序も対象も変えた書き直し', t('assertThat(a).isEqualTo(1); assertThat(b).isNotNull();'), t('assertThat(c).isNotNull(); assertThat(d).isEqualTo(1);')],
  ])('検知しない: %s', (_, before, after) => expect(java(before, after)).toEqual([]));
  test('前後の処理の検証が減ったら、テストの数によらず 1 件にまとめる', () => {
    const tests = '@Test void t() { go(); } @Test void u() { assertThat(b).isEqualTo(2); }';
    expect(java(`@BeforeEach void up() { assertThat(a).isEqualTo(1); } ${tests}`, `@BeforeEach void up() { } ${tests}`)).toEqual(['assertionRemoved']);
  });
  test('説明の追加は、検証の数に影響しない', () =>
    expect(java(t('assertThat(a).as("x").isEqualTo(1);'), t('assertThat(a).isEqualTo(1);'))).toEqual([]));
});
