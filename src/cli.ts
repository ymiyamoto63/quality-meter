#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { BASELINE_FILE, entriesOf, formatBaseline } from './baseline.js';
import { check, collectBaseline, mutationTargets } from './check.js';
import { Git } from './git.js';
import { writePdf } from './pdf.js';
import { toMarkdown } from './report.js';
import { toHtml } from './reportHtml.js';
import { checkRequirements } from './requirements.js';
import { UsageError } from './types.js';

const USAGE = `使い方: qm check --base <ブランチかコミット> [出力の指定]
        qm requirements --base <ブランチかコミット> [出力の指定]
                      全 E2E テストの結果から、要件充足率を判定する
        qm mutation-targets --base <ブランチかコミット> --project <名前>
                      変更したソースを、PIT の targetClasses か StrykerJS の --mutate に渡す形で出す
        qm baseline   いまある静的解析の指摘とアーキテクチャ規則の違反を、既存のものとして記録する

出力の指定(いくつでも組み合わせられる):
        --json <出力先>      ほかのツールで読むための結果
        --markdown <出力先>  開発者向けの結果
        --html <出力先>      承認者向けのレポート
        --pdf <出力先>       承認者向けのレポートの PDF。Chrome、Chromium、Edge のどれかが必要
        --title <題名>       承認者向けのレポートに出す変更の題名。省くと最新のコミットの件名

終了コード: 0 = 合格、1 = 不合格(測定不能を含む)、2 = 設定や実行の誤り`;

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      base: { type: 'string' },
      project: { type: 'string' },
      json: { type: 'string' },
      markdown: { type: 'string' },
      html: { type: 'string' },
      pdf: { type: 'string' },
      title: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (positionals.length === 1 && positionals[0] === 'baseline') {
    const baseline = collectBaseline(process.cwd());
    writeFileSync(path.join(new Git(process.cwd()).root, BASELINE_FILE), formatBaseline(baseline));
    const count = entriesOf(baseline).reduce((sum, e) => sum + e.count, 0);
    console.log(`既存の指摘と違反 ${count} 件を ${BASELINE_FILE} に記録しました。取り込むには人の承認が必要です`);
    return 0;
  }
  if (positionals.length === 1 && positionals[0] === 'mutation-targets' && values.base && values.project) {
    console.log(mutationTargets(process.cwd(), values.base, values.project));
    return 0;
  }
  const judge = { check, requirements: checkRequirements }[positionals[0] ?? ''];
  if (positionals.length !== 1 || !judge || !values.base) throw new UsageError(USAGE);

  const result = judge(process.cwd(), values.base);
  const markdown = toMarkdown(result);
  if (values.json) writeFileSync(values.json, `${JSON.stringify(result, null, 2)}\n`);
  if (values.markdown) writeFileSync(values.markdown, markdown);
  console.log(markdown);
  if (values.html || values.pdf) {
    const git = new Git(process.cwd());
    const about = { app: git.repositoryName(), title: values.title?.trim() || git.subject(), createdAt: new Date() };
    if (values.html) writeFileSync(values.html, toHtml(result, about));
    if (values.pdf) writePdf(toHtml(result, about, { expanded: true }), values.pdf);
  }
  return result.verdict === 'pass' ? 0 : 1;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(e instanceof UsageError || (e as { code?: string }).code?.startsWith('ERR_PARSE_ARGS') ? (e as Error).message : e);
  process.exitCode = 2;
}
