import { XMLParser, XMLValidator } from 'fast-xml-parser';
import path from 'node:path';
import type { CoverageByFile } from '../types.js';

interface Line { nr: string; mi?: string; ci?: string; mb: string; cb: string }
interface SourceFile { name: string; line?: Line[] }
interface Package { name: string; sourcefile?: SourceFile[] }
interface Container { group?: Container[]; package?: Package[] }

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  isArray: (name) => ['group', 'package', 'sourcefile', 'line'].includes(name),
});

/**
 * @param resolve パッケージ内のパス(例: app/order/OrderService.java)をリポジトリ内のパスに変える。
 */
export function parseJacoco(xml: string, resolve: (sourcePath: string) => string): CoverageByFile {
  const valid = XMLValidator.validate(xml);
  if (valid !== true) throw new Error(`XML が壊れています: ${valid.err.msg}`);
  const report = (parser.parse(xml) as { report?: Container }).report;
  if (report === undefined) throw new Error('JaCoCo のレポートではありません');

  const result: CoverageByFile = new Map();
  const visit = (container: Container): void => {
    container.group?.forEach(visit);
    for (const pkg of container.package ?? []) {
      for (const file of pkg.sourcefile ?? []) {
        const branches = (file.line ?? []).flatMap((line) => [
          ...repeat(Number(line.cb), { lines: [Number(line.nr)], covered: true }),
          ...repeat(Number(line.mb), { lines: [Number(line.nr)], covered: false }),
        ]);
        const steps = (file.line ?? []).filter((line) => Number(line.mi ?? 0) + Number(line.ci ?? 0) > 0)
          .map((line) => ({ lines: [Number(line.nr)], covered: Number(line.ci) > 0 }));
        result.set(resolve(path.posix.join(pkg.name, file.name)), { branches, steps });
      }
    }
  };
  visit(report);
  return result;
}

function repeat<T>(count: number, value: T): T[] {
  if (!Number.isInteger(count) || count < 0) throw new Error('分岐の件数が数値ではありません');
  return Array.from({ length: count }, () => value);
}
