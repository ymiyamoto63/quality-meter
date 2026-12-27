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
    ['定数にした入力の一覧の減少', "test.each(['a', 'b', 'c'])('t', (n) => { expect(f(n)).toBe(1); });", "const LIST = ['a'] as const; test.each(LIST)('t', (n) => { expect(f(n)).toBe(1); });", ['caseRemoved']],
    ['変数を、それ自身と比べる', t('expect(a).toEqual([]);'), t('expect(a).toEqual(a);'), ['assertionRemoved']],
    ['条件の中への移動', t('expect(a).toBe(1);'), t('if (ready) { expect(a).toBe(1); }'), ['assertionWeakened']],
    ['検証より前の、条件付きの return', t('expect(a).toBe(1);'), t('if (!ready) return; expect(a).toBe(1);'), ['assertionWeakened']],
    ['検証より前の return', t('expect(a).toBe(1);'), t('return; expect(a).toBe(1);'), ['assertionRemoved']],
    ['検証の失敗の握りつぶし', t('expect(a).toBe(1);'), t('try { expect(a).toBe(1); } catch { log(); }'), ['assertionRemoved']],
    ['削除したテストと似た、別の検証の追加', `${t('open(page); expect(total(1)).toBe(3);')} test('u', () => { open(page); expect(name(4)).toBe('x'); });`, t("open(page); expect(total(1)).toBe(3); expect(total(2)).toBe(5);"), ['testRemoved']],
    ['別のテストで書き換えただけの検証を、移り先とみなさない', "test('t', () => { save(); expect(page.status()).toBe('ok'); expect(a).toBe(1); }); test('u', () => { save(); expect(page.status()).toBe('ok'); });", "test('t', () => { save(); expect(a).toBe(1); }); test('u', () => { save(); expect(form.page.status()).toBe('ok'); });", ['assertionRemoved']],
    ['一部だけのパラメーター化', `${t('expect(f(1)).toBe(2);')} test('u', () => { expect(f(3)).toBe(6); }); test('v', () => { expect(f(5)).toBe(9); });`, "test.each([[1, 2], [3, 6]])('t %i', (n, e) => { expect(f(n)).toBe(e); });", ['testRemoved']],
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
    ['同じ入力の一覧を定数にする', "test.each(['a', 'b'])('t', (n) => { expect(f(n)).toBe(1); });", "const LIST = ['a', 'b']; test.each(LIST)('t', (n) => { expect(f(n)).toBe(1); });"],
    ['2 つのテストのパラメーター化', `${t('const r = f(1); expect(r).toBe(2);')} test('u', () => { const r = f(3); expect(r).toBe(6); });`, "test.each([[1, 2], [3, 6]])('f(%i)', (n, e) => { const r = f(n); expect(r).toBe(e); });"],
    ['1 つのテストの分割', t('const r = f(1); expect(r.a).toBe(1); expect(r.b).toBe(2);'), "test('a', () => { const r = f(1); expect(r.a).toBe(1); }); test('b', () => { const r = f(1); expect(r.b).toBe(2); });"],
    ['複数の検証を 1 つのオブジェクトにまとめる', t('expect(r.a).toBe(1); expect(r.b).toBe(2);'), t('expect(r).toEqual({ a: 1, b: 2 });')],
    ['後始末の try と、失敗を投げ直す catch', t('expect(a).toBe(1); expect(b).toBe(2);'), t('try { expect(a).toBe(1); } finally { close(); } try { expect(b).toBe(2); } catch (e) { throw e; }')],
    ['同じ呼び出しを 2 回して比べる', t('expect(f()).toBe(1);'), t('expect(f()).toBe(f());')],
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

test('期待値だけを変えた入力の行を、人が見る変更として知らせる', () => {
  const each = (rows: string) => ({ 'a.spec.ts': `test.each([${rows}])('t', (n, e) => { expect(f(n)).toBe(e); });` });
  const result = judge(each('[1, true], [2, false]'), each('[1, true], [2, true]'));
  expect(result).toMatchObject({ status: 'pass', notices: [{ rule: 'expectationChanged', message: expect.stringContaining('[2, false] から [2, true]') }] });
});

test('入力の数を読み取れなくなったら知らせる', () => {
  const each = (table: string) => ({ 'a.spec.ts': `test.each(${table})('t', (n) => { expect(f(n)).toBe(1); });` });
  expect(judge(each('[1, 2]'), each('load()')).notices).toMatchObject([{ message: expect.stringContaining('読み取れなくなりました') }]);
});

test('検証をまとめ直したときは、合否に数えずに移り先を知らせる', () => {
  const result = judge(
    { 'a.spec.ts': "test('t', () => { const r = f(1); expect(r.a).toBe(1); expect(r.b).toBe(2); });" },
    { 'a.spec.ts': "test('a', () => { const r = f(1); expect(r.a).toBe(1); }); test('b', () => { const r = f(1); expect(r.b).toBe(2); });" },
  );
  expect(result).toMatchObject({ status: 'pass', notices: [{ message: expect.stringContaining('別のテストへ移した') }] });
});

test('共通の関数の変更は、使うテストの数によらず 1 件にまとめる', () => {
  const file = (expected: number) => ({ 'a.spec.ts': `const ok = (v) => { expect(v).toBe(${expected}); }; test('t', () => { ok(a); }); test('u', () => { ok(b); });` });
  expect(judge(file(1), file(2)).notices).toHaveLength(1);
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
    ['性質テストで試す数の減少', '@Property void p(@ForAll int n) { assertThat(f(n)).isTrue(); }', '@Property(tries = 1) void p(@ForAll int n) { assertThat(f(n)).isTrue(); }', ['caseRemoved']],
    ['入力を返すメソッドの減少', '@ParameterizedTest @MethodSource("in") void t(int n) { assertThat(f(n)).isTrue(); } static Stream<Integer> in() { return Stream.of(1, 2); }', '@ParameterizedTest @MethodSource("in") void t(int n) { assertThat(f(n)).isTrue(); } static Stream<Integer> in() { return Stream.of(1); }', ['caseRemoved']],
    ['共通のメソッドが求める例外の一般化', `${t('bad(a);')} void bad(int n) { assertThatThrownBy(() -> f(n)).isInstanceOf(FooException.class); }`, `${t('bad(a);')} void bad(int n) { assertThatThrownBy(() -> f(n)).isInstanceOf(RuntimeException.class); }`, ['assertionWeakened']],
    ['AssertionError の握りつぶし', t('assertThat(a).isEqualTo(1);'), t('try { assertThat(a).isEqualTo(1); } catch (AssertionError ignored) { return; }'), ['assertionRemoved']],
    ['条件の中への移動', t('assertThat(a).isEqualTo(1);'), t('if (System.getProperty("x") != null) { assertThat(a).isEqualTo(1); }'), ['assertionWeakened']],
    ['変数を、それ自身と比べる', t('assertEquals(1, a);'), t('assertEquals(a, a);'), ['assertionRemoved']],
    ['検証を消して、別の検証を強くする', t('assertThat(a).isEqualTo(1); assertThat(b).isEqualTo(2);'), t('assertThat(a).containsExactly(1, 3, 5);'), ['assertionRemoved']],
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
    ['検証を並べたテストのパラメーター化', t('assertThat(f("a")).isEqualTo(1); assertThat(f("b")).isEqualTo(2);'), '@ParameterizedTest @CsvSource({"a,1", "b,2"}) void t(String s, int n) { assertThat(f(s)).isEqualTo(n); }'],
    ['複数の検証を 1 つの一覧にまとめる', t('assertThat(X.ok()).isTrue(); assertThat(Y.ok()).isTrue(); assertThat(Z.ok()).isFalse();'), t('assertThat(all(X, Y, Z)).filteredOn(v -> v.ok()).containsExactly(X, Y);')],
    ['対象のコードの例外を受け取る catch', t('assertThat(a).isEqualTo(1);'), t('try { go(); assertThat(a).isEqualTo(1); } catch (IOException e) { throw new RuntimeException(e); }')],
  ])('検知しない: %s', (_, before, after) => expect(java(before, after)).toEqual([]));
  test('前後の処理の検証が減ったら、テストの数によらず 1 件にまとめる', () => {
    const tests = '@Test void t() { go(); } @Test void u() { assertThat(b).isEqualTo(2); }';
    expect(java(`@BeforeEach void up() { assertThat(a).isEqualTo(1); } ${tests}`, `@BeforeEach void up() { } ${tests}`)).toEqual(['assertionRemoved']);
  });
  test('説明の追加は、検証の数に影響しない', () =>
    expect(java(t('assertThat(a).as("x").isEqualTo(1);'), t('assertThat(a).isEqualTo(1);'))).toEqual([]));
});
