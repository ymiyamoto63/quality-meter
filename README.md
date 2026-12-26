# quality-meter

AI がコーディングする前提で、変更ごとに品質を測り、合否を返すコマンドラインツールです。
テストや解析の実行は既存ツールに任せ、そのレポートを読んで「変更した箇所」だけを判定します。

いま判定できるのは**変更行のブランチカバレッジ**です。静的解析、アーキテクチャ規則、テスト弱体化の検知は、これから加えます。

## 使い方

Node.js 22 以上が必要です。

```bash
npm ci && npm run build

# 対象アプリのリポジトリで、テストを実行してレポートを出してから
node <quality-meter の場所>/dist/cli.js check --base origin/main --json result.json
```

終了コードは、合格が 0、不合格が 1、設定や実行の誤りが 2 です。

設定は、対象リポジトリのルートの `quality-meter.yml` に書きます。例は [examples/sample-app/quality-meter.yml](examples/sample-app/quality-meter.yml) にあります。

## 判定の規則

- 分岐元の行か、分岐の行き先の行が変更されていれば、その分岐を数えます。
- プロジェクトごとに判定し、1 つでも不合格なら全体を不合格にします。
- レポートがない、読めない、ソースより古い、変更したファイルを含まない場合は「測定不能」とし、不合格にします。
- 設定は変更前(base)の版を使います。同じ変更の中で基準を下げても効きません。最初に導入する変更だけは、作業中の設定を使います。

## 対象アプリ側の準備

- **Vitest:** `coverage.reporter` に `json` を加え、`coverage.include` を必ず設定します。設定しないと、どのテストからも読み込まれないファイルがレポートに現れません。
- **JaCoCo:** `report` ゴールで XML を出します。複数モジュールでは、`coverage` にレポートを並べます。
- **CI:** 比較元のコミットが必要なため、履歴を取得します(GitHub Actions では `fetch-depth: 0`)。

## 既知の制約

- Vue の `v-model` などは、コンパイル時に作られた分岐も数えます。
- `/* v8 ignore */` や `@Generated` による除外は、まだ検知しません。

## 開発

```bash
npm run typecheck
npm test
```

[examples/sample-app](examples/sample-app) は、Vue と Spring Boot(Java 25)の検証用アプリです。
