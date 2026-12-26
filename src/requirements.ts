import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { parsePlaywright, type E2eTest } from './collectors/playwright.js';
import { parseSpecification, type Criterion, type Specification } from './collectors/specification.js';
import { parseTestCode, TEST_CODE } from './collectors/testCode.js';
import {
  conclude, fromAbsolute, guard, isInside, localDate, matcher, newestChange, NotMeasured, OWN_FILES, prepare, readReport, testMatcher,
  type Context,
} from './context.js';
import { judgeRequirements, judgeSpecification, WHOLE, type Confirmation } from './gates/requirements.js';
import { UsageError, type CheckResult, type GateResult } from './types.js';

export { WHOLE };

/**
 * すべての E2E テストの結果から、要件充足率を判定する。
 * 全 E2E の実行には時間がかかるため、変更ごとの check とは分けて、夜間やリリース前に使う。
 */
export function checkRequirements(cwd: string, baseRef: string, today = localDate()): CheckResult {
  return inspectRequirements(cwd, baseRef, today).result;
}

/** 判定に加えて、証跡をまとめるために、受け入れ基準ごとのテストも返す。 */
export function inspectRequirements(
  cwd: string, baseRef: string, today = localDate(),
): { result: CheckResult; confirmations: Confirmation[] } {
  const { context, configSource } = prepare(cwd, baseRef, today);
  if (!context.config.requirements) throw new UsageError('requirements と gates.requirements が設定されていません');
  let confirmations: Confirmation[] = [];
  const gates = [
    guard('specification', WHOLE, 0, () => measureSpecification(context)),
    guard('requirements', WHOLE, context.config.requirements.min, () => {
      const judged = measureRequirements(context);
      confirmations = judged.confirmations;
      return judged.gate;
    }),
  ];
  return { result: conclude(context, configSource, gates), confirmations };
}

/** 変更前後の仕様書を比べる。レポートは使わない。 */
export function measureSpecification(context: Context): GateResult | string {
  const { root, git, base, config, changes } = context;
  if (config.requirements!.annotation) return '要件をテストのコードに書く設定のため、仕様書は判定していません';
  const isSpec = matcher(config.requirements!.specs);
  if (![...changes.touched].some(isSpec)) return '仕様書に変更がありません';

  const before = git.files(base).filter(isSpec).map((f) => parseSpecification(f, git.fileAt(base, f)!));
  const isTest = config.projects.map(testMatcher);
  const testFiles = git.files().filter((f) => TEST_CODE.test(f) && isTest.some((t) => t(f)));
  const texts = new Map(testFiles.map((f) => [f, readFileSync(path.join(root, f), 'utf8')]));
  return judgeSpecification(before, readSpecifications(context), (id) => {
    const files = [...texts].filter(([, text]) => new RegExp(`${id}(?!\\d)`).test(text)).map(([f]) => f);
    return { exists: files.length > 0, touched: files.some((f) => changes.touched.has(f)) };
  }, context.exempt);
}

function measureRequirements(context: Context): ReturnType<typeof judgeRequirements> {
  const { root, git, config } = context;
  const { reports, min, annotation, texts, evidence } = config.requirements!;
  const written = annotation ? [] : readSpecifications(context);
  if (!annotation && written.length === 0) throw new NotMeasured(`仕様書がありません: ${config.requirements!.specs.join(', ')}`);

  const files = git.files();
  // 全体の判定なので、変更箇所に限らず、すべてのソースより新しいレポートを求める
  const sources = files.filter((f) => !OWN_FILES.includes(f) && config.projects.some((p) => isInside(f, p.root)));
  const newest = newestChange(root, sources);
  const tests = reports.flatMap((report) => {
    const { rootDir, tests: found } = readReport(root, { root: '.' }, report, newest, parsePlaywright);
    return found.map((t) => ({
      ...t,
      file: locate(root, files, rootDir, t.file),
      // 記録だけがあってファイルのないものを、証跡として数えない
      attachments: t.attachments.filter((a) => a.body || (existsSync(a.path!) && statSync(a.path!).size > 0)),
    }));
  });
  if (tests.length === 0) throw new NotMeasured('レポートに E2E テストが1つもありません');
  if (!annotation) return judgeRequirements(written, tests, min, emptyTests(root), context.exempt, evidence);
  const { specification, tagged } = fromAnnotations(tests, annotation, texts ? readReport(root, { root: '.' }, texts, newest, parseTexts) : {});
  if (specification.criteria.length === 0) throw new NotMeasured(`注釈 ${annotation} の付いた E2E テストが1つもありません`);
  return judgeRequirements([specification], tagged, min, emptyTests(root), context.exempt, evidence);
}

function parseTexts(json: string): Record<string, string> {
  const texts = JSON.parse(json) as unknown;
  if (typeof texts !== 'object' || texts === null || Object.values(texts).some((t) => typeof t !== 'string')) {
    throw new Error('番号から文章への対応を書いてください');
  }
  return texts as Record<string, string>;
}

/** 注釈の「番号 文章」を受け入れ基準として読む。文章は、同じ番号のテストのどれか 1 つにあればよい。 */
function fromAnnotations(
  tests: E2eTest[], type: string, texts: Record<string, string>,
): { specification: Specification; tagged: E2eTest[] } {
  const criteria = new Map<string, Criterion>();
  const tagged = tests.map((t) => {
    const own = t.annotations.filter((a) => a.type === type).map((a) => /^(\S+)\s*([\s\S]*)$/.exec(a.description.trim())!);
    for (const [, id, text] of own) {
      const known = criteria.get(id!);
      if (!known) criteria.set(id!, { id: id!, level: '必須', text: text!, file: t.file, line: t.line });
      else if (!known.text) known.text = text!;
    }
    // 仕様書の番号と同じ仕組みで照らし合わせる
    return { ...t, tags: own.map(([, id]) => id!) };
  });
  for (const c of criteria.values()) c.text ||= texts[c.id] ?? '';
  return { specification: { criteria: [...criteria.values()], problems: [] }, tagged };
}

function readSpecifications({ root, git, config }: Context): Specification[] {
  const isSpec = matcher(config.requirements!.specs);
  return git.files().filter(isSpec).map((f) => parseSpecification(f, readFileSync(path.join(root, f), 'utf8')));
}

/** コンテナの中で実行したレポートでは絶対パスが合わないため、末尾の一致でも探す。 */
function locate(root: string, files: string[], rootDir: string, file: string): string {
  const full = path.join(rootDir, file);
  if (existsSync(full)) return fromAbsolute(root, full);
  return files.find((f) => f.endsWith(`/${path.basename(rootDir)}/${file}`)) ?? files.find((f) => f.endsWith(`/${file}`)) ?? file;
}

function emptyTests(root: string): (test: E2eTest) => boolean {
  const lines = new Map<string, Set<number>>();
  return ({ file, line }) => {
    if (!lines.has(file)) {
      const full = path.join(root, file);
      const { tests } = existsSync(full) ? parseTestCode(file, readFileSync(full, 'utf8')) : { tests: [] };
      lines.set(file, new Set(tests.filter((t) => t.assertions.length === 0).map((t) => t.line)));
    }
    return lines.get(file)!.has(line);
  };
}
