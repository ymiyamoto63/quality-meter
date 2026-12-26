import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { Issue } from '../gates/newIssues.js';

export interface ArchitectureReport {
  /** 実際に検査した規則。 */
  rules: string[];
  issues: Issue[];
}

interface Problem { '@type'?: string; '@message'?: string; '#text'?: string }
export interface JunitTest {
  '@name': string; '@classname'?: string; failure?: Problem[]; error?: Problem[]; skipped?: unknown; flakyFailure?: unknown; flakyError?: unknown;
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  isArray: (name) => ['testsuite', 'testcase', 'failure', 'error'].includes(name),
});

export function parseJunit(xml: string): JunitTest[] {
  const valid = XMLValidator.validate(xml);
  if (valid !== true) throw new Error(`XML が壊れています: ${valid.err.msg}`);
  const doc = parser.parse(xml) as { testsuite?: { testcase?: JunitTest[] }[]; testsuites?: { testsuite?: { testcase?: JunitTest[] }[] } };
  const suites = doc.testsuite ?? doc.testsuites?.testsuite;
  if (!suites) throw new Error('JUnit の XML の形ではありません');
  return suites.flatMap((s) => s.testcase ?? []);
}

/**
 * ArchUnit と Spring Modulith のテスト結果を読む。
 * @param locate クラスを含む名前とファイル名から、ソースのパスを求める。
 */
export function parseArchitectureTests(
  xml: string, locate: (qualifiedName: string, fileName: string) => string,
): ArchitectureReport {
  const rules: string[] = [];
  const issues: Issue[] = [];
  for (const test of parseJunit(xml)) {
    if (test.skipped !== undefined) continue;
    // クラス名は、ArchUnit の規則では単純名、通常のテストではパッケージ付きで出る
    const rule = `${(test['@classname'] ?? '').split('.').at(-1)}.${test['@name']}`;
    rules.push(rule);
    for (const problem of [...(test.failure ?? []), ...(test.error ?? [])]) {
      for (const text of violations(rule, problem)) issues.push(toIssue(rule, text, locate));
    }
  }
  return { rules, issues };
}

function violations(rule: string, problem: Problem): string[] {
  const text = (problem['#text'] ?? '').replace(/\r/g, '').split(/\n\s+at |\nCaused by: /)[0]!;
  const archUnit = /Architecture Violation \[Priority: [^\n]*was violated \([^\n]*\):\n([\s\S]*)$/.exec(text);
  // 循環の違反は、字下げした複数行で続く
  const found = archUnit
    ? archUnit[1]!.split(/\n(?=\S)/)
    : problem['@type']?.startsWith('org.springframework.modulith.')
      ? text.split(/(?:^|\n)- /).slice(1)
      : [];
  const result = found.map((v) => v.trim()).filter((v) => v !== '');
  // 規則の書き誤りや起動の失敗を、違反なしと取り違えない
  if (result.length === 0) throw new Error(`${rule} が違反以外の理由で失敗しています`);
  return result;
}

function toIssue(rule: string, text: string, locate: (name: string, file: string) => string): Issue {
  const place = /\(([^()\s:]+\.java):(\d+)\)/.exec(text);
  const name = /<([^\s<>(]+)/.exec(text)?.[1] ?? /[\w$]+(?:\.[\w$]+)+/.exec(text)?.[0] ?? '';
  // 循環は、参照の一つひとつではなく、つながる単位の並びで見分ける
  const cycle = /^Cycle detected: ([\s\S]*?)\n\s*1\. /.exec(text)?.[1];
  const snippet = (cycle ? `Cycle detected: ${cycle}` : text)
    .replace(/\(([^()\s:]+\.java):\d+\)/g, '($1)')
    .replace(/lambda\$([^$\s]+)\$\d+/g, 'lambda$$$1')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    rule,
    file: locate(name, place?.[1] ?? ''),
    line: place ? Number(place[2]) : undefined,
    snippet,
    message: snippet,
  };
}
