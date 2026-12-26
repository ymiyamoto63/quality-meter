#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { BASELINE_FILE, entriesOf, formatBaseline } from './baseline.js';
import { check, collectBaseline, mutationTargets } from './check.js';
import { collectEvidence, writeManifest, type EvidenceFile, type RequirementEvidence } from './evidence.js';
import { Git } from './git.js';
import { writePdf } from './pdf.js';
import { toMarkdown } from './report.js';
import { toHtml } from './reportHtml.js';
import { inspectRequirements } from './requirements.js';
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
        --evidence <出力先>  要件ごとの画面ショットと動画、目録、承認者向けのレポート(requirements だけ)。空のフォルダーに書く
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
      evidence: { type: 'string' },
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
  const command = positionals[0];
  if (positionals.length !== 1 || (command !== 'check' && command !== 'requirements') || !values.base) throw new UsageError(USAGE);
  if (values.evidence && command !== 'requirements') throw new UsageError('--evidence は qm requirements で使ってください');

  const git = new Git(process.cwd());
  // 出力したファイルを変更と数えないよう、先に調べる
  const clean = git.isClean();
  const { result, confirmations } = command === 'requirements'
    ? inspectRequirements(process.cwd(), values.base)
    : { result: check(process.cwd(), values.base), confirmations: [] };
  if (values.evidence && !clean) {
    result.warnings.push('コミットしていない変更がある状態で判定しました。証跡がどの版のものかを、コミットだけでは特定できません');
  }
  const markdown = toMarkdown(result);
  if (values.json) writeFileSync(values.json, `${JSON.stringify(result, null, 2)}\n`);
  if (values.markdown) writeFileSync(values.markdown, markdown);
  console.log(markdown);
  if (values.html || values.pdf || values.evidence) {
    const about = { app: git.repositoryName(), title: values.title?.trim() || git.subject(), createdAt: new Date() };
    if (values.html) writeFileSync(values.html, toHtml(result, about));
    let evidence: RequirementEvidence[] = [];
    if (values.evidence) {
      const directory = values.evidence;
      evidence = collectEvidence(confirmations, directory);
      writeManifest(directory, about, result, clean, evidence);
      writeFileSync(path.join(directory, 'report.html'), toHtml(result, about, { evidence, sourceOf: (f) => f.path }));
    }
    if (values.pdf) {
      // 動画は PDF に載せられないため、画面ショットだけを埋め込む
      const sourceOf = (f: EvidenceFile) => f.kind === 'video' ? undefined
        : `data:image/${path.extname(f.path).slice(1).replace('jpg', 'jpeg')};base64,${readFileSync(path.join(values.evidence!, f.path), 'base64')}`;
      writePdf(toHtml(result, about, { expanded: true, evidence, sourceOf }), values.pdf);
    }
  }
  return result.verdict === 'pass' ? 0 : 1;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(e instanceof UsageError || (e as { code?: string }).code?.startsWith('ERR_PARSE_ARGS') ? (e as Error).message : e);
  process.exitCode = 2;
}
