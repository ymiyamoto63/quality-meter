# quality-meter

AI がコーディングする前提で、変更ごとに品質を測り、合否を返すコマンドラインツールです。
テストや解析の実行は既存ツールに任せ、そのレポートを読んで「変更した箇所」だけを判定します。

いま判定できるのは次の 2 つです。アーキテクチャ規則とテスト弱体化の検知は、これから加えます。

- **変更行のブランチカバレッジ:** JaCoCo と Vitest のレポートを読みます。
- **静的解析の新規指摘:** SARIF 2.1.0 形式のレポート(ESLint、SpotBugs など)を読みます。

## 使い方

Node.js 22 以上が必要です。

```bash
npm ci && npm run build

# 対象アプリのリポジトリで、テストを実行してレポートを出してから
node <quality-meter の場所>/dist/cli.js check --base origin/main --json result.json
```

終了コードは、合格が 0、不合格が 1、設定や実行の誤りが 2 です。

静的解析の指摘がすでにある場合は、最初に `qm baseline` で既存の指摘を `quality-meter-baseline.json` に記録します。以後は、記録にない指摘だけを新規と数えます。

設定は、対象リポジトリのルートの `quality-meter.yml` に書きます。例は [examples/sample-app/quality-meter.yml](examples/sample-app/quality-meter.yml) にあります。

## 判定の規則

- 分岐元の行か、分岐の行き先の行が変更されていれば、その分岐を数えます。
- プロジェクトごとに判定し、1 つでも不合格なら全体を不合格にします。
- レポートがない、読めない、ソースより古い、変更したファイルを含まない場合は「測定不能」とし、不合格にします。
- 設定と既存の指摘の記録は、変更前(base)の版を使います。同じ変更の中で基準を下げたり記録を増やしたりしても効きません。最初に導入する変更だけは、作業中の版を使います。
- 静的解析の指摘は、規則、ファイル、該当行の内容で見分けます。行がずれたりファイルを改名したりしても、新規には数えません。
- `eslint-disable` などで抑制した指摘も、レポートに残っていれば新規に数えます。
- 深刻度の点数(`security-severity`)が 7.0 以上の指摘は、`error` として扱います。

設定と記録は、CODEOWNERS で人の承認を必須にしてください。

## 対象アプリ側の準備

- **Vitest:** `coverage.reporter` に `json` を加え、`coverage.include` を必ず設定します。設定しないと、どのテストからも読み込まれないファイルがレポートに現れません。
- **ESLint:** `@microsoft/eslint-formatter-sarif` で出力します。指摘があると終了コードが 1 になるため、CI では続けて判定が動くようにします。
- **SpotBugs:** Maven プラグインの `sarifOutput` を有効にします。
- **JaCoCo:** `report` ゴールで XML を出します。複数モジュールでは、`coverage` にレポートを並べます。
- **CI:** 比較元のコミットが必要なため、履歴を取得します(GitHub Actions では `fetch-depth: 0`)。

## 既知の制約

- Vue の `v-model` などは、コンパイル時に作られた分岐も数えます。
- `/* v8 ignore */` や `@Generated` による除外は、まだ検知しません。
- ESLint などのツール側の設定で規則を外す変更は検知しません。ツールの設定も CODEOWNERS で保護してください。
- `typescript-eslint` 8.77 は TypeScript 7 に対応していないため、検証用アプリでは 6.0 を使っています。

## 開発

```bash
npm run typecheck
npm test
```

[examples/sample-app](examples/sample-app) は、Vue と Spring Boot(Java 25)の検証用アプリです。
