import { mergeScriptCovs, type ScriptCov } from '@bcoe/v8-coverage';
import type { SourceMapInput } from '@jridgewell/trace-mapping';
import { parse } from 'acorn';
import astV8ToIstanbul from 'ast-v8-to-istanbul';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { UsageError } from '../types.js';

/** ブラウザーが 1 つのページで実行した JavaScript。Playwright の page.coverage が返す形のうち、source だけをファイル名に替えたもの。 */
interface Recorded { url: string; source: string; functions: ScriptCov['functions'] }

interface Location { start: { line: number; column: number } }
interface FileCoverage {
  path: string;
  branchMap: Record<string, { type: string; loc: Location }>;
  b: Record<string, number[]>;
  statementMap: Record<string, Location>;
  s: Record<string, number>;
  fnMap: Record<string, { loc: Location }>;
  f: Record<string, number>;
}

interface Browsed {
  /** Vitest の coverage-final.json と同じ形。 */
  report: Record<string, FileCoverage>;
  /** 最も古い記録の時刻。レポートがソースより古いかどうかを、記録の時刻で判定するために使う。 */
  recordedAt: Date;
}

/**
 * E2E テストがブラウザーで実行した記録を、ソースのカバレッジに変える。
 * @param directory 記録の JSON と、記録が指す JavaScript を置いたフォルダー。JavaScript には、ソースマップを埋め込んでおく。
 * @param root ソースマップにあるパスの起点にするフォルダー。この中にないソースは含めない。
 */
export async function readBrowserCoverage(directory: string, root: string): Promise<Browsed> {
  const records = existsSync(directory) ? readdirSync(directory).filter((f) => f.endsWith('.json')).map((f) => path.join(directory, f)) : [];
  if (records.length === 0) throw new UsageError(`E2E テストの実行の記録がありません: ${directory}`);

  const merged = new Map<string, ScriptCov>();
  for (const record of records) {
    for (const { url, source, functions } of JSON.parse(readFileSync(record, 'utf8')) as Recorded[]) {
      const known = merged.get(source);
      const script = { scriptId: source, url, functions };
      merged.set(source, known ? mergeScriptCovs([known, script])! : script);
    }
  }

  const report: Browsed['report'] = {};
  for (const [source, { url, functions }] of merged) {
    const code = readFileSync(path.join(directory, path.basename(source)), 'utf8');
    const map = /\/\/# sourceMappingURL=data:application\/json;(?:charset=[\w-]+;)?base64,(\S+)\s*$/.exec(code)?.[1];
    if (!map) throw new UsageError(`${source} にソースマップが埋め込まれていません`);
    const sourceMap = JSON.parse(Buffer.from(map, 'base64').toString('utf8')) as SourceMapInput & { sources: (string | null)[] };
    // 開発用のサーバーはソースを 1 つずつ返すため、URL がそのままソースの場所になる
    const served = path.join(root, decodeURIComponent(new URL(url).pathname));
    sourceMap.sources = sourceMap.sources.map((s) => (isFile(served) ? served : inRoot(root, s)));
    const converted = await astV8ToIstanbul({
      code,
      sourceMap: sourceMap as never,
      ast: parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true }) as never,
      coverage: { url: `file://${path.join(root, source)}`, functions },
    });
    for (const [file, coverage] of Object.entries(converted)) {
      if (!existsSync(file) || file.includes('/node_modules/')) continue;
      const found = coverage as unknown as FileCoverage;
      if (report[file]) add(report[file], found);
      else report[file] = found;
    }
  }
  return { report, recordedAt: new Date(Math.min(...records.map((r) => statSync(r).mtimeMs))) };
}

/** 開発用のサーバーは、同じソースを、読み込む先の URL だけが違う別の JavaScript として返すことがある。位置で対応付けて足す。 */
function add(total: FileCoverage, more: FileCoverage): void {
  const at = ({ start }: Location) => `${start.line}:${start.column}`;
  const branches = new Map(Object.entries(more.branchMap).map(([id, b]) => [`${b.type} ${at(b.loc)}`, more.b[id]!]));
  for (const [id, b] of Object.entries(total.branchMap)) {
    const counts = branches.get(`${b.type} ${at(b.loc)}`);
    total.b[id] = total.b[id]!.map((n, i) => n + (counts?.[i] ?? 0));
  }
  const statements = new Map(Object.entries(more.statementMap).map(([id, s]) => [at(s), more.s[id]!]));
  for (const [id, s] of Object.entries(total.statementMap)) total.s[id]! += statements.get(at(s)) ?? 0;
  const functions = new Map(Object.entries(more.fnMap).map(([id, f]) => [at(f.loc), more.f[id]!]));
  for (const [id, f] of Object.entries(total.fnMap)) total.f[id]! += functions.get(at(f.loc)) ?? 0;
}

/** ソースマップのパスは、ビルドの出力先から見た相対パスになる。出力先がどこでも読めるよう、前から削って、あるファイルを探す。 */
function inRoot(root: string, source: string | null): string {
  const parts = (source ?? '').split('/').filter((p) => p !== '..' && p !== '.');
  const found = parts.map((_, i) => path.join(root, ...parts.slice(i))).find(isFile);
  return found ?? path.join(root, 'node_modules', ...parts);
}

function isFile(file: string): boolean {
  return existsSync(file) && statSync(file).isFile();
}
