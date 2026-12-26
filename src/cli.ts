#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { check } from './check.js';
import { toMarkdown } from './report.js';
import { UsageError } from './types.js';

const USAGE = `使い方: qm check --base <ブランチかコミット> [--json <出力先>] [--markdown <出力先>]

終了コード: 0 = 合格、1 = 不合格(測定不能を含む)、2 = 設定や実行の誤り`;

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      base: { type: 'string' },
      json: { type: 'string' },
      markdown: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (positionals.length !== 1 || positionals[0] !== 'check' || !values.base) throw new UsageError(USAGE);

  const result = check(process.cwd(), values.base);
  const markdown = toMarkdown(result);
  if (values.json) writeFileSync(values.json, `${JSON.stringify(result, null, 2)}\n`);
  if (values.markdown) writeFileSync(values.markdown, markdown);
  console.log(markdown);
  return result.verdict === 'pass' ? 0 : 1;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(e instanceof UsageError || (e as { code?: string }).code?.startsWith('ERR_PARSE_ARGS') ? (e as Error).message : e);
  process.exitCode = 2;
}
