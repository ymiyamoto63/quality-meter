#!/usr/bin/env node
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { BASELINE_FILE, entriesOf, formatBaseline } from './baseline.js';
import { check, collectBaseline, mutationTargets, projectRoot } from './check.js';
import { readBrowserCoverage } from './collectors/browserCoverage.js';
import { collectEvidence, writeManifest, type EvidenceFile, type RequirementEvidence } from './evidence.js';
import { Git } from './git.js';
import { writePdf } from './pdf.js';
import { toMarkdown } from './report.js';
import { toHtml } from './reportHtml.js';
import { inspectRequirements } from './requirements.js';
import { collectDeployments } from './trends/deployments.js';
import { addToHistory, readHistory } from './trends/history.js';
import { toTrendHtml, trendMarkdown } from './trends/html.js';
import { measureTrends, trendsConfig } from './trends/record.js';
import { UsageError } from './types.js';
import { prove } from './verification/prove.js';
import { verify } from './verification/measure.js';
import { toVerificationHtml, verificationMarkdown } from './verification/report.js';

const USAGE = `使い方: qm check --base <ブランチかコミット> [出力の指定]
        qm requirements --base <ブランチかコミット> [出力の指定]
                      全 E2E テストの結果から、要件充足率を判定する
        qm mutation-targets --base <ブランチかコミット> --project <名前>
                      変更したソースを、PIT の targetClasses か StrykerJS の --mutate に渡す形で出す
        qm browser-coverage --input <記録のフォルダー> --project <名前> --output <出力先>
                      E2E テストがブラウザーで実行した記録を、設定の coverage(vitest-json)で読める形に変える
        qm baseline   いまある静的解析の指摘とアーキテクチャ規則の違反を、既存のものとして記録する
        qm deployments [--days <日数>]
                      GitHub Actions からデプロイの記録を集め、設定の trends.deployments.path に書く。gh コマンドを使う
        qm record --history <記録のファイル> [--at <日時>]
                      構造の劣化、テストの不安定さ、デプロイの失敗と手戻りを測り、記録に 1 件加える
        qm trends --history <記録のファイル> [出力の指定]
                      記録の推移を出す
        qm prove --classpath <クラスの場所> --output <出力先のフォルダー> [--unwind <繰り返しの上限>]
                      重要ロジックの証明を JBMC で実行し、結果を書く。jbmc コマンドを使う
        qm verification [出力の指定]
                      重要ロジックを、形式検証でどこまで確かめたかを出す

出力の指定(いくつでも組み合わせられる):
        --json <出力先>      ほかのツールで読むための結果
        --markdown <出力先>  開発者向けの結果
        --html <出力先>      承認者向けのレポート
        --pdf <出力先>       承認者向けのレポートの PDF。Chrome、Chromium、Edge のどれかが必要
        --evidence <出力先>  要件ごとの画面ショットと動画、目録、承認者向けのレポート(requirements だけ)。空のフォルダーに書く
        --history <記録>     承認者向けのレポートに、これまでの推移を添える(check、requirements)
        --title <題名>       承認者向けのレポートに出す変更の題名。省くと最新のコミットの件名

終了コード: 0 = 合格、1 = 不合格(測定不能を含む。record では、測れなかった指標がある。verification では、指定した重要ロジックに反例か信頼できない結果がある)、2 = 設定や実行の誤り`;

async function main(argv: string[]): Promise<number> {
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
      history: { type: 'string' },
      at: { type: 'string' },
      days: { type: 'string' },
      classpath: { type: 'string' },
      input: { type: 'string' },
      output: { type: 'string' },
      unwind: { type: 'string' },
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
  if (positionals.length === 1 && positionals[0] === 'browser-coverage' && values.input && values.project && values.output) {
    const { report, recordedAt } = await readBrowserCoverage(values.input, projectRoot(process.cwd(), values.project));
    mkdirSync(path.dirname(values.output), { recursive: true });
    writeFileSync(values.output, JSON.stringify(report));
    utimesSync(values.output, recordedAt, recordedAt);
    console.log(`E2E テストが実行したソース ${Object.keys(report).length} 個のカバレッジを ${values.output} に書きました`);
    return 0;
  }
  if (positionals.length === 1 && positionals[0] === 'deployments') {
    const days = Number(values.days ?? 60);
    if (!(days > 0)) throw new UsageError('--days は正の数にしてください');
    const git = new Git(process.cwd());
    const { deployments } = trendsConfig(git).trends;
    if (!deployments) {
      console.log('trends.deployments が設定されていないため、デプロイの記録は集めません');
      return 0;
    }
    const found = collectDeployments(git, deployments, new Date(Date.now() - days * 86_400_000));
    const output = path.join(git.root, deployments.path);
    mkdirSync(path.dirname(output), { recursive: true });
    writeFileSync(output, `${JSON.stringify(found, null, 2)}\n`);
    console.log(`${days} 日間のデプロイ ${found.length} 回を ${deployments.path} に書きました`);
    return 0;
  }
  if (positionals.length === 1 && positionals[0] === 'record' && values.history) {
    const at = new Date(values.at ?? Date.now());
    if (Number.isNaN(at.getTime())) throw new UsageError(`--at の日時を読めません: ${values.at}`);
    const { record, problems } = measureTrends(process.cwd(), at);
    addToHistory(values.history, record);
    console.log(trendMarkdown(readHistory(values.history), problems));
    return problems.length > 0 ? 1 : 0;
  }
  if (positionals.length === 1 && positionals[0] === 'trends' && values.history) {
    const records = readHistory(values.history);
    if (records.length === 0) throw new UsageError(`推移の記録がありません: ${values.history}`);
    const about = { app: new Git(process.cwd()).repositoryName(), title: values.title?.trim() || '品質は良くなっているか', createdAt: new Date() };
    if (values.markdown) writeFileSync(values.markdown, trendMarkdown(records));
    if (values.html) writeFileSync(values.html, toTrendHtml(records, about));
    if (values.pdf) writePdf(toTrendHtml(records, about, { expanded: true }), values.pdf);
    console.log(trendMarkdown(records));
    return 0;
  }
  if (positionals.length === 1 && positionals[0] === 'prove' && values.classpath && values.output) {
    const unwind = Number(values.unwind ?? 10);
    if (!Number.isInteger(unwind) || unwind < 1) throw new UsageError('--unwind は 1 以上の整数にしてください');
    const names = prove(process.cwd(), { classpath: values.classpath, output: values.output, unwind });
    console.log(`JBMC で ${names.length} 件を実行し、${values.output} に書きました。成否は qm verification で判定します`);
    return 0;
  }
  if (positionals.length === 1 && positionals[0] === 'verification') {
    const found = verify(process.cwd());
    const about = { app: new Git(process.cwd()).repositoryName(), title: values.title?.trim() || '重要な処理は、どこまで確かめたか', createdAt: new Date() };
    if (values.json) writeFileSync(values.json, `${JSON.stringify(found, null, 2)}\n`);
    if (values.markdown) writeFileSync(values.markdown, verificationMarkdown(found));
    if (values.html) writeFileSync(values.html, toVerificationHtml(found, about));
    if (values.pdf) writePdf(toVerificationHtml(found, about, { expanded: true }), values.pdf);
    console.log(verificationMarkdown(found));
    return found.verdict === 'pass' ? 0 : 1;
  }
  const command = positionals[0];
  if (positionals.length !== 1 || (command !== 'check' && command !== 'requirements') || !values.base) throw new UsageError(USAGE);
  if (values.evidence && command !== 'requirements') throw new UsageError('--evidence は qm requirements で使ってください');

  const history = values.history ? readHistory(values.history) : [];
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
    if (values.html) writeFileSync(values.html, toHtml(result, about, { history }));
    let evidence: RequirementEvidence[] = [];
    if (values.evidence) {
      const directory = values.evidence;
      evidence = collectEvidence(confirmations, directory);
      writeManifest(directory, about, result, clean, evidence);
      writeFileSync(path.join(directory, 'report.html'), toHtml(result, about, { evidence, history, sourceOf: (f) => f.path }));
    }
    if (values.pdf) {
      // 動画は PDF に載せられないため、画面ショットだけを埋め込む
      const sourceOf = (f: EvidenceFile) => f.kind === 'video' ? undefined
        : `data:image/${path.extname(f.path).slice(1).replace('jpg', 'jpeg')};base64,${readFileSync(path.join(values.evidence!, f.path), 'base64')}`;
      writePdf(toHtml(result, about, { expanded: true, evidence, history, sourceOf }), values.pdf);
    }
  }
  return result.verdict === 'pass' ? 0 : 1;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  console.error(e instanceof UsageError || (e as { code?: string }).code?.startsWith('ERR_PARSE_ARGS') ? (e as Error).message : e);
  process.exitCode = 2;
}
