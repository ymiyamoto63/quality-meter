import { parse } from 'yaml';

export const LEVELS = ['必須', '任意', '廃止'] as const;

export interface Criterion {
  id: string;
  level: (typeof LEVELS)[number];
  text: string;
  file: string;
  line: number;
}

export interface SpecProblem {
  file: string;
  line: number;
  /** 問題のある行か、受け入れ基準の番号。 */
  target: string;
  message: string;
}

export interface Specification {
  /** 仕様書の先頭に宣言した機能コード。 */
  feature?: string;
  criteria: Criterion[];
  problems: SpecProblem[];
}

export const CRITERION_ID = /^AC-([A-Z][A-Z0-9]*)-\d{3}$/;
const HEADING = '受け入れ基準';

/** 書式の誤った行を読み飛ばすと要件が数えられなくなるため、読めない行はすべて問題として返す。 */
export function parseSpecification(file: string, text: string): Specification {
  const lines = text.replace(/\r/g, '').split('\n');
  const criteria: Criterion[] = [];
  const problems: SpecProblem[] = [];
  const problem = (line: number, target: string, message: string) => problems.push({ file, line, target, message });

  const end = lines[0]?.trim() === '---' ? lines.findIndex((l, i) => i > 0 && l.trim() === '---') : -1;
  const feature = end > 0 ? featureOf(lines.slice(1, end).join('\n')) : undefined;
  if (!feature) problem(1, 'feature', '先頭に feature: ORDER の形で機能コード(英大文字と数字)を書いてください');

  let inSection = false;
  let depth = 0;
  let fence = false;
  let current: Criterion | undefined;
  lines.forEach((line, i) => {
    if (i <= end) return;
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) return;
    const heading = /^(#+)\s+(.*?)\s*$/.exec(line);
    if (heading) {
      current = undefined;
      if (heading[2] === HEADING) [inSection, depth] = [true, heading[1]!.length];
      else if (heading[1]!.length <= depth) inSection = false;
      return;
    }
    const item = /^[-*+]\s+(.*?)\s*$/.exec(line) ?? /^\d+[.)]\s+(.*?)\s*$/.exec(line);
    if (!item) {
      // 字下げした続きの行も、文言の変化を見るために含める
      if (current && /^\s+\S/.test(line)) current.text += ` ${line.trim()}`;
      else if (line.trim() !== '') current = undefined;
      if (/^\s*([-*+]|\d+[.)])\s*[[［]?AC-/.test(line)) problem(i + 1, line.trim(), `受け入れ基準は字下げせずに書いてください: ${line.trim()}`);
      return;
    }
    current = undefined;
    const body = item[1]!;
    if (!inSection && !/^[[［]?AC-/.test(body)) return;
    const parsed = /^\[([^\]]+)\]\[([^\]]+)\]\s*(\S.*)$/.exec(body);
    const id = CRITERION_ID.exec(parsed?.[1] ?? '');
    const level = LEVELS.find((l) => l === parsed?.[2]);
    if (!parsed || !id || !level) {
      problem(i + 1, body, `受け入れ基準は [AC-ORDER-001][必須] の形で書いてください: ${body}`);
      return;
    }
    if (!inSection) problem(i + 1, parsed[1]!, `「${HEADING}」の見出しの下に書いてください: ${parsed[1]}`);
    if (feature && id[1] !== feature) problem(i + 1, parsed[1]!, `番号の機能コードが、この仕様書の ${feature} と違います: ${parsed[1]}`);
    current = { id: parsed[1]!, level, text: parsed[3]!, file, line: i + 1 };
    criteria.push(current);
  });
  if (criteria.length === 0 && problems.length === 0) problem(1, HEADING, '受け入れ基準が1つもありません');
  return { feature, criteria, problems };
}

function featureOf(frontMatter: string): string | undefined {
  try {
    const { feature } = (parse(frontMatter) ?? {}) as { feature?: unknown };
    return typeof feature === 'string' && /^[A-Z][A-Z0-9]*$/.test(feature) ? feature : undefined;
  } catch {
    return undefined;
  }
}
