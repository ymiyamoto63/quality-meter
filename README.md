# quality-meter

AI がコーディングする前提で、変更ごとに品質を測り、合否を返すコマンドラインツールです。
テストや解析の実行は既存ツールに任せ、そのレポートを読んで「変更した箇所」だけを判定します。

変更ごとに次の 5 つを判定します。

- **変更行のブランチカバレッジ:** JaCoCo と Vitest のレポートを読みます。
- **変更行のミューテーションスコア:** StrykerJS と PIT のレポートを読みます。
- **静的解析の新規指摘:** SARIF 2.1.0 形式のレポート(ESLint、SpotBugs など)を読みます。
- **アーキテクチャ規則の新規違反:** dependency-cruiser の JSON と、ArchUnit、Spring Modulith のテスト結果を読みます。
- **テスト弱体化:** 変更前後のテストコード(Vitest、Playwright、JUnit)を比べます。レポートは使いません。

これとは別に、すべての E2E テストの結果から**要件充足率**を判定します。

> **v0.1.0 は試用版です。** 基準値は仮の値で、設定の書き方は次の版で変わることがあります。`report-only: true` を付け、結果を見るだけの使い方を勧めます。判定でマージを止める使い方は、まだ勧めません。

## 使い方

はじめての人は、1 から順に進めてください。各判定の細かい規則は、後ろの[詳細](#判定の規則)にあります。

1. [インストールする](#1-インストールする)
2. [サンプルアプリで試す](#2-サンプルアプリで試す)
3. [自分のアプリに入れる](#3-自分のアプリに入れる)
4. [pull request ごとに動かす](#4-pull-request-ごとに動かす)
5. [結果を読んで直す](#5-結果を読んで直す)
6. [判定を増やす](#6-判定を増やす)

### 1. インストールする

Node.js 22 以上と Git が必要です。npm には公開していないため、リポジトリを取得してビルドします。

```bash
git clone --branch v0.1.0 https://github.com/ymiyamoto63/quality-meter.git ~/quality-meter
cd ~/quality-meter && npm ci && npm run build

# この後の例で使う短い名前。続けて使うなら ~/.bashrc などに書く
qm() { node ~/quality-meter/dist/cli.js "$@"; }
qm --help
```

GitHub Actions だけで使うなら、手元へのインストールは要りません。

### 2. サンプルアプリで試す

付属のアプリに、テストのない関数を足して判定します。

```bash
# サンプルを、独立したリポジトリとして用意する
cp -r ~/quality-meter/examples/sample-app ~/qm-sample && cd ~/qm-sample
printf 'node_modules/\ncoverage/\nreports/\ntarget/\n' > .gitignore
git init -b main && git add -A && git commit -m base

# テストのない関数を足す
git switch -c feature/shipping-fee
printf '\nexport const shippingFee = (total: number) => (total >= 5000 ? 0 : 500);\n' >> frontend/src/quantity.ts

# レポートを作る
cd frontend && npm ci
npm run lint && npm run arch && npm test
npx stryker run --mutate "$(qm mutation-targets --base main --project frontend)"

# 判定する
cd .. && qm check --base main --html /tmp/report.html
```

ブランチカバレッジとミューテーションスコアが 0% で不合格になります。`/tmp/report.html` をブラウザーで開くと、承認者向けのレポートを見られます。

次に `frontend/src/quantity.spec.ts` へテストを足し、レポートの作成と判定をやり直すと、合格に変わります。

```ts
import { shippingFee } from './quantity';

test('5000円以上は送料無料', () => {
  expect(shippingFee(5000)).toBe(0);
  expect(shippingFee(4999)).toBe(500);
});
```

### 3. 自分のアプリに入れる

最初は、カバレッジとテスト弱体化の 2 つだけで始めるのが簡単です。

**テストがレポートを出すようにします。** Vitest は `coverage.reporter` に `json` を加え、`coverage.include` を設定します。Maven は JaCoCo の `report` ゴールを動かします。書き方は、サンプルの [vite.config.ts](examples/sample-app/frontend/vite.config.ts) と [pom.xml](examples/sample-app/backend/pom.xml) にあります。

**レポートと依存パッケージを `.gitignore` に入れます。** 入れないと、`node_modules` の中身まで変更したファイルとして数えます。

**リポジトリのルートに `quality-meter.yml` を置きます。** `root` はリポジトリのルートから、`coverage` と `tests` は `root` から見たパスです。

```yaml
version: 1
projects:
  frontend:
    root: frontend
    coverage: { format: vitest-json, path: coverage/coverage-final.json }
    tests: ["src/**/*.spec.ts"]
  backend:
    root: backend
    coverage: { format: jacoco-xml, path: target/site/jacoco/jacoco.xml }
    tests: ["src/test/java/**"]
gates:
  branchCoverage: { min: 80 }
  testWeakening: { maxUnexplained: 0 }
# 測る意味がないファイル
exclude: ["**/*.config.ts", "frontend/src/main.ts"]
```

**テストを実行してから判定します。** `--base` には、比べる元のブランチかコミットを書きます。

```bash
(cd frontend && npx vitest run --coverage)
(cd backend && mvn test)
qm check --base origin/main
```

### 4. pull request ごとに動かす

`.github/workflows/quality.yml` の例です。結果はジョブの要約に出て、承認者向けのレポートもそこから開けます。

```yaml
name: quality
on: pull_request
permissions:
  contents: read
jobs:
  quality:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0 # 比較元のコミットが必要
      - uses: actions/setup-node@v7
        with:
          node-version: 22
      - uses: actions/setup-java@v6
        with:
          distribution: temurin
          java-version: 25
          cache: maven
      - run: npm ci && npx vitest run --coverage
        working-directory: frontend
      - run: mvn -B -ntp test
        working-directory: backend
      - uses: ymiyamoto63/quality-meter@v0.1.0
        with:
          base: HEAD^1 # pull request の merge commit の親。先に進んだ main の変更を含めない
          report-only: true # 判定の不合格でジョブを止めない。設定や実行の誤りでは止まる
```

PDF、要件の判定、推移などの指定は [GitHub Actions の詳細](#github-actions)にあります。

### 5. 結果を読んで直す

| 判定 | 意味 | 次にすること |
| --- | --- | --- |
| 合格 | 基準を満たした | なし |
| 不合格 | 基準を満たさない | 「該当箇所」のファイルと行を見て、下のとおりに直す |
| 測定不能(不合格) | レポートがない、読めない、ソースより古い、変更したファイルを含まない | テストや解析を実行し直し、`quality-meter.yml` のパスを確かめる |
| 対象なし | 調べる変更がないか、レポートを設定していない | なし。理由の欄で確かめられる |

不合格のときの直し方です。

- **ブランチカバレッジ:** 示された行を実行するテストを足します。
- **ミューテーションスコア:** 示された変異(わざと入れた誤り)で失敗するように、テストの検証を足します。
- **静的解析、アーキテクチャ規則:** 新しく増えた指摘や違反を直します。
- **テスト弱体化:** 消したり緩めたりしたテストを戻します。
- **正当な理由がある場合:** 人の承認を記録して[例外](#例外)にします。ブランチカバレッジには使えません。

「期待値が変わったテスト」と「確認してほしい変更」は、合否に数えません。人が見て確かめてください。

終了コードは、合格が 0、不合格が 1、設定や実行の誤りが 2 です。

### 6. 判定を増やす

慣れてきたら、必要なものを足します。すべてを使った設定の例は [examples/sample-app/quality-meter.yml](examples/sample-app/quality-meter.yml) にあります。

| したいこと | 設定 | 説明 |
| --- | --- | --- |
| 静的解析の新しい指摘を止める | `sarif` と `gates.staticAnalysis` | [対象アプリ側の準備](#対象アプリ側の準備) |
| 設計の規則への新しい違反を止める | `architecture` と `gates.architecture` | [アーキテクチャ規則](#アーキテクチャ規則) |
| テストが誤りを見つけられるかを測る | `mutation` と `gates.mutationScore` | [ミューテーションスコア](#ミューテーションスコア) |
| 要件が E2E テストで確かめられているかを測る | `requirements` と `gates.requirements` | [要件充足率](#要件充足率) |
| 品質の推移を見る | `trends` | [推移を見る指標](#推移を見る指標) |
| 重要な処理をどこまで証明したかを見る | `verification` | [形式検証の網羅性](#形式検証の網羅性) |

静的解析の指摘やアーキテクチャ規則の違反がすでにあるアプリでは、最初に `qm baseline` を実行し、できた `quality-meter-baseline.json` をコミットします。以後は、記録にないものだけを新規と数えます。

### コマンドの一覧

対象アプリのリポジトリの中で実行します。すべての引数は `qm --help` で見られます。

| コマンド | すること |
| --- | --- |
| `qm check --base <比較元>` | 変更を判定する |
| `qm requirements --base <比較元>` | 全 E2E テストの結果から、要件充足率を判定する |
| `qm mutation-targets --base <比較元> --project <名前>` | ミューテーションテストの対象を、変更したソースに絞って出す |
| `qm baseline` | いまある指摘と違反を、既存のものとして記録する |
| `qm browser-coverage --input <記録> --project <名前> --output <出力先>` | E2E テストがブラウザーで実行した記録を、カバレッジに変える |
| `qm deployments` | GitHub Actions からデプロイの記録を集める |
| `qm record --history <記録>` | 推移の指標を測り、記録に 1 件加える |
| `qm trends --history <記録>` | 推移を出す |
| `qm prove --classpath <クラス> --output <出力先>` | 重要な処理の証明を JBMC で実行する |
| `qm verification` | 形式検証の網羅性を出す |

`check` と `requirements` の結果は、`--json`、`--markdown`、`--html`、`--pdf` を付けるとファイルにも書きます。

### 承認者向けのレポート

`--html` と `--pdf` を付けると、開発の手法を知らない承認者にも読めるレポートを作ります。`check` と `requirements` のどちらでも使えます。

```bash
qm check --base origin/main --html report.html --pdf report.pdf --title "変更の題名"
```

- 総合判定、不合格の理由と次にすること、検査ごとの結果を、図と平易な言葉で示します。開発担当向けの詳細は最後にまとめます。
- HTML は 1 つのファイルで完結し、ネットワークがなくても開けます。画面の「PDF に保存・印刷」からも PDF にできます。
- `--pdf` には Chrome、Chromium、Edge のどれかと、日本語のフォントが必要です。自動で見つからなければ、環境変数 `QM_BROWSER` に実行ファイルのパスを書きます。
- `--title` を省くと、最新のコミットの件名を出します。

### 画面を E2E テストで確かめるアプリのカバレッジ

画面を主に E2E テストで確かめていると、単体テストだけのカバレッジは実際より低く出ます。E2E テストがブラウザーで実行した分を重ねられます。

1. アプリを開発用のサーバー(`vite`)で動かし、E2E テストを実行します。本番用のビルドでは、1 つの分岐の位置が単体テストと食い違うため使いません。
2. テストごとに Playwright の `page.coverage.startJSCoverage({ resetOnNavigation: false })` で記録し、`stopJSCoverage()` の結果を 1 つのフォルダーに書きます。`source` の内容は同じフォルダーの `.js` に分けて保存し、JSON の `source` にはそのファイル名を書きます。同じ内容のファイルは 1 つで足ります。
3. `qm browser-coverage --input <フォルダー> --project frontend --output frontend/coverage/e2e.json` で変えます。
4. 設定の `coverage` に、単体テストのレポート、E2E のレポートの順に並べます。どちらかで実行した処理を、実行したとみなします。

```yaml
coverage:
  - { format: vitest-json, path: coverage/coverage-final.json }
  - { format: vitest-json, path: coverage/e2e.json }
```

カバレッジは「実行したか」だけを表します。E2E テストが、実行した処理の結果まで確かめたとは限りません。

## 判定の規則

- 分岐元の行か、分岐の行き先の行が変更されていれば、その分岐を数えます。
- 変更した処理が、テストで一度でも実行されたかも、同じ基準で判定します。分岐のない変更は、この割合だけで判定します。
- プロジェクトごとに判定し、1 つでも不合格なら全体を不合格にします。
- レポートがない、読めない、ソースより古い、変更したファイルを含まない場合は「測定不能」とし、不合格にします。
- 設定、既存の指摘の記録、例外は、変更前(base)の版を使います。同じ変更の中で書き換えたり新しく置いたりしても効きません。設定を最初に導入する変更だけは、作業中の版を使います。
- 静的解析の指摘は、規則、ファイル、該当行の内容で見分けます。行がずれたりファイルを改名したりしても、新規には数えません。
- `eslint-disable` などで抑制した指摘も、レポートに残っていれば新規に数えます。
- 深刻度の点数(`security-severity`)が 7.0 以上の指摘は、`error` として扱います。

### ミューテーションスコア

テストが見つけた変異の数を、変更行にある変異の数で割った値です。

- テストが実行していない行の変異も、見つけられなかったものとして数えます。
- `critical` に書いた重要ロジックは、別に計算して高い基準(`criticalMin`)で判定します。重要ロジックは人が指定します。
- コンパイルできない変異は数えません。意味が変わらない変異は、例外に理由を書いて分母から外せます。
- 変更したソースが対象に入っていなければ、測定不能とします。
- PIT の `excludedClasses` のように、ツールの設定で変異を入れない対象があれば、`mutation` の `exclude` にも書きます。書かないと、変更したときに測定不能になります。
- 分けて実行した結果は、`path` に `*` を使ってまとめて読めます。
- 毎回は実行しないアプリでは、`gates.mutationScore` に `required: false` を書きます。レポートが 1 つもなければ判定せず、`critical` のファイルを変えたときだけ、実行していないことを知らせます。

時間がかかるため、変更したソースに絞って実行します。何も出力されなければ、実行は不要です。

```bash
classes=$(qm mutation-targets --base origin/main --project backend)
[ -z "$classes" ] || (cd backend && mvn test-compile org.pitest:pitest-maven:mutationCoverage -DtargetClasses="$classes")

files=$(qm mutation-targets --base origin/main --project frontend)
[ -z "$files" ] || (cd frontend && npx stryker run --mutate "$files")
```

### アーキテクチャ規則

- 設定の `rules` に書いた規則がレポートになければ、測定不能とします。規則を消して合格することを防ぐためです。
- dependency-cruiser は重さが `error` の違反を数えます。`--ignore-known` で隠した違反も数えます。
- ArchUnit の `FreezingArchRule` は使わないでください。凍結した違反はテスト結果に出ないため、数えられません。

### テスト弱体化

| 規則名 | 検知する変化 |
| --- | --- |
| `testRemoved` | テストがなくなった |
| `testDisabled` | `skip`、`only`、`@Disabled`、`assumeTrue` などが増えた |
| `assertionRemoved` | テストの中の検証が減った。`AssertionError` を受け取って続ける `try` の中の検証と、変数をそれ自身と比べる検証は数えない |
| `assertionWeakened` | `toBe` から `toBeTruthy` のように、検証が緩くなった。条件が成り立ったときだけ実行されるようになった |
| `caseRemoved` | `test.each`、`@ValueSource`、同じファイルの一覧や `@MethodSource` の入力が減った。jqwik の `tries` が減った |
| `measurementExcluded` | `v8 ignore`、`@Generated`、`Stryker disable`、`@SuppressFBWarnings` が増えた |

`beforeEach` や `@BeforeEach` などの前後の処理へ移した検証は、減ったとみなしません。前後の処理の検証そのものが減ったら、1 件として数えます。

名前の変更とファイルの移動は、テストの本文の一致度で追います。

テストの分割、統合、パラメーター化では、テストごとの検証は減っても、全体では減りません。なくなった検証の一つ一つに、別のテストで増えたほぼ同じ検証が見つかれば、移したとみなします。このときも、移り先を合否に数えずに知らせます。

期待値の変更は、仕様の変更に合わせたのか、誤った動きに合わせたのかを機械で決められません。合否には数えず、レポートの上のほうに「人が確認する項目」として分けて示します。モックの追加も、合否に数えずに知らせます。

### 要件充足率

受け入れ基準は、機能ごとの Markdown 仕様書に 1 行ずつ書きます。

```markdown
---
feature: ORDER
---
# 注文

## 受け入れ基準

- [AC-ORDER-001][必須] 在庫を超える数量は注文できず、エラーが表示される
- [AC-ORDER-002][任意] 注文履歴をCSVで出力できる
- [AC-ORDER-003][廃止] 注文内容をFAXで送信できる
```

- 番号は `AC-機能コード-3桁の連番` です。廃止した番号は再利用しません。行も消さずに「廃止」とします。
- 求める振る舞いが変わるときは、元の番号を廃止し、新しい番号を付けます。
- Playwright のテストには、`{ tag: '@AC-ORDER-001' }` のように番号を付けます。
- 必須の基準は、番号の付いたテストがすべて合格したときだけ「確認済み」と数えます。失敗、スキップ、再実行での合格、`test.fail()` は数えません。任意の基準は、合否に数えずに知らせます。
- 仕様書にない番号がテストにあれば不合格にします。
- 要件をテストのコードに書くアプリでは、`specs` の代わりに `annotation: requirement` のように注釈の種類を書きます。注釈の説明を「番号 文章」として読み、番号ごとに判定します。番号だけを書いた注釈の文章は、`texts` に指定した JSON(`{ "番号": "文章" }`)で補えます。テストのない要件は見つけられないため、番号とテストの対応は別に確かめてください。
- 仕様書を変えた変更では、`check` が書式、番号の重複、行の削除、廃止した番号の再利用を調べます。区分や文言の変更は、合否に数えずに知らせます。

### 要件の証跡

要件ごとに、E2E テストの画面ショットと動画を残せます。設定の `requirements` に `evidence: [screenshot, video]` と書くと、合格したテストに証跡がない必須の基準を、確認済みと数えません。

```bash
# Playwright の screenshot と video を 'on' にして、全 E2E を実行してから
qm requirements --base HEAD --evidence evidence --pdf evidence.pdf
```

- `evidence/report.html`: 承認者向けのレポート。画面ショットと動画を要件ごとに見られます。
- `evidence/evidence.json`: 目録。コミット、テストの結果、実行日時、各ファイルの SHA-256 を書きます。
- `evidence/<番号>/`: 画面ショットと動画。

`--pdf` には画面ショットだけを載せます。テストの途中の画面を残すには、`testInfo.attach('在庫不足の表示', { body: await page.screenshot(), contentType: 'image/png' })` のように添付します。名前が説明として出ます。録画の設定の例は [examples/sample-app/frontend/playwright.config.ts](examples/sample-app/frontend/playwright.config.ts) にあります。

Playwright の `video.show` は、操作を動画に表示するために、画面へインラインのスタイルを足します。Content Security Policy で禁じているアプリでは違反になるため、代わりに `launchOptions.slowMo` で操作をゆっくりにしてください。

画面には、テストに使ったデータがそのまま写ります。公開の場所に置く証跡では、実在の人の情報や鍵をテストに使わないでください。

## 推移を見る指標

合否には使わず、時間とともに良くなっているかを見る指標です。設定の `trends` に書きます。

| 指標 | 計算 |
| --- | --- |
| コード重複率 | ほかの場所と重複している行 ÷ 全行。jscpd の JSON を読みます。空行、import、テストは数えません |
| 複雑な関数への集中度 | 複雑度が 10 を超える関数の「複雑度 × √行数」の合計 ÷ 全関数の合計([SlopCodeBench](https://arxiv.org/html/2603.24755) の侵食度)。ツールが直接計算します |
| フレーク率 | 同じコミットで結果が変わったテスト ÷ 2 回以上実行したテスト。Playwright の JSON と JUnit の XML を読みます |
| 変更失敗率 | 失敗したか、次に障害対応のデプロイが続いたデプロイ ÷ 全デプロイ(直近 28 日) |
| 手戻り率 | 障害対応の変更を含むデプロイ ÷ 全デプロイ(直近 28 日) |

```yaml
trends:
  duplication: { format: jscpd-json, path: trends/jscpd-report.json }
  repeatedTests:
    - { format: playwright-json, path: "trends/e2e-*/results.json" }
    - { format: junit-xml, path: "trends/backend-*/TEST-*.xml" }
  deployments: { workflow: deploy.yml, step: 新しい版に切り替える, reworkLabel: hotfix, path: trends/deployments.json }
```

```bash
npx jscpd --reporters json --output trends frontend/src backend/src/main/java
qm deployments                       # GitHub Actions の記録を gh で集める
qm record --history history.jsonl    # 測って 1 件加える
qm trends --history history.jsonl --html trends.html --pdf trends.pdf
```

- 記録は 1 行 1 件の JSON です。測れなかった指標は、0 とせずに記録から省き、終了コードを 1 にします。過去のコミットを取り出して `record --at <日時>` で測れば、さかのぼって埋められます。
- テストは、毎回同じ状態から始めて 2 回以上実行してください。前の実行のデータが残っていると、結果の変化がテストの不安定さとは限りません。
- `step` は、新しい版に切り替える手順の名前です。そこまで進まなかった実行は、デプロイと数えません。
- 障害への対応として予定外に出す変更には、`reworkLabel` のラベルを pull request に付けます。取り消し(題名が `Revert` で始まるコミット)も障害対応と数えます。squash か merge commit で取り込んでください。ラベルがリポジトリにない間は、手戻り率を測りません。途中から付け始めたときは、`reworkSince: 2026-12-26` のように開始日を書くと、それより前のデプロイを手戻りの計算から外します。
- 最新の値を、28 日以上前の記録(なければ最も古い記録)と比べて、改善、横ばい、悪化を示します。横ばいとみなす差は、重複率 0.5、集中度 1、変更失敗率と手戻り率 5 ポイントです(仮の値)。
- `check` と `requirements` に `--history` を付けると、承認者向けのレポートに推移を添えます。リリースの判定に使えます。
- GitHub Actions では `command: trends` と `history: <記録のファイル>` を付けます。加えた記録の保管は、呼び出す側の手順で行ってください。

## 形式検証の網羅性

人が重要と指定した処理について、いつも成り立つべき性質を、どこまで確かめたかを示します。1 つの割合にはまとめません。設定の `verification` に、重要ロジックのファイルと、検証の結果を書きます。

```yaml
verification:
  logic: quality-meter-logic.yml
  reports:
    - { format: jbmc-json, path: "verification/jbmc/*.json" }
    - { format: alloy-receipt, path: verification/alloy/receipt.json }
    - { format: junit-xml, path: "backend/target/surefire-reports/TEST-*PropertyTest.xml" }
```

| 方法(`by`) | 道具 | 分かること |
| --- | --- | --- |
| `code-proof` | [JBMC](https://www.cprover.org/jbmc/) | プログラムそのものが、すべての入力で性質を満たす |
| `design-model` | [Alloy](https://alloytools.org/) | 設計の模型が、決めた大きさまでのすべての状態で性質を満たす |
| `property-test` | jqwik、fast-check | 自動で作った多数の入力で性質を満たした。証明には数えない |

重要ロジックは [examples/sample-app/quality-meter-logic.yml](examples/sample-app/quality-meter-logic.yml) の形で書きます。

- `approved` は、人が重要と指定した日です。ない処理は「候補」として分けて示し、どの数にも、合否にも含めません。このファイルも CODEOWNERS で保護してください。
- 確かめる方法がまだない性質も、`by` を省いて書きます。網羅性の分母に入ります。
- `assumes` には、正しいとみなしただけの仮定を書きます。件数を示します。
- 前提が矛盾していると、どんな性質も成り立ってしまいます。`code-proof` には `reached` を必ず書きます。同じ前提の後に `assert false` を置いた、失敗するはずの検証です。Alloy では、同じ模型のどれかのコマンドで例が見つかることを求めます。
- 指定した処理に、反例、結果の欠落、前提の問題が 1 つでもあれば不合格です。まだ確かめていない性質は、不合格にせずに示します。

```bash
sudo apt-get install jbmc
mvn test-compile
qm prove --classpath backend/target/test-classes:backend/target/classes --output verification/jbmc
qm verification --html verification.html
```

JBMC はコンパイル済みのクラスを読むため、Java 25 のコードをそのまま調べられます(5.95.1 で確認)。証明は、テストのフォルダーに引数を持つ static メソッドとして書きます。引数には、あり得るすべての値が入ります。

- `Math` や `java.time` など JDK の中身は読まず、「何を返すか分からない」とみなします。このため、JDK に頼る処理では、正しくても反例が出ることがあります。向くのは、数の計算と条件分岐だけの処理です。日時、コレクション、ストリームを使う処理は、性質テストか設計の検証で確かめてください。
- 繰り返しが `--unwind` の回数で終わることも確かめます。終わらなければ、証明とは数えません。

## 例外

正当な理由があるものは、対象アプリの `quality-meter-exceptions.yml` に、対象、理由、期限を書いて通します。承認した人と日付(`approvedBy` と `approved`)がない例外は、申請中とみなして使いません。不合格の結果には、そのまま写せる書き出しが付きます。例外は本体の変更より先に、単独で取り込みます。テスト弱体化とミューテーションスコアの例外は、本体の変更の中で消します。判定には変更前の版を使うため、消しても効きます。残すと、期限まで同じ対象の別の変更も通るためです。期限を過ぎると効きません。書き方は [examples/sample-app/quality-meter-exceptions.yml](examples/sample-app/quality-meter-exceptions.yml) にあります。ブランチカバレッジには例外を使えません。

仕様書と、設定、記録、例外、重要ロジックの 4 ファイルは、CODEOWNERS で人の承認を必須にしてください。AI と人が同じ GitHub アカウントを使う場合は、GitHub の上では人の承認を区別できません。AI には、人が承認を伝えたときだけ `approvedBy` と `approved` を書かせます。

## 対象アプリ側の準備

- **Vitest:** `coverage.reporter` に `json` を加え、`coverage.include` を必ず設定します。設定しないと、どのテストからも読み込まれないファイルがレポートに現れません。
- **StrykerJS:** `json` レポーターを使います。ソースコードを文字列として読むテストは、変異を入れたコードで失敗するため、StrykerJS 用の Vitest の設定で外します。
- **PIT:** `outputFormats` に `XML` を指定します。`targetClasses` を pom.xml に書くと、コマンドで絞れなくなります。
- **ESLint:** `@microsoft/eslint-formatter-sarif` で出力します。指摘があると終了コードが 1 になるため、CI では続けて判定が動くようにします。
- **SpotBugs:** Maven プラグインの `sarifOutput` を有効にします。
- **JaCoCo:** `report` ゴールで XML を出します。複数モジュールでは、`coverage` にレポートを並べます。
- **dependency-cruiser:** `--output-type json` で出力します。プロジェクトのルートで実行します。
- **ArchUnit、Spring Modulith:** `mvn -Dmaven.test.failure.ignore=true test` で実行します。違反でビルドが止まると、後のレポートが作られません。テストの失敗そのものは、別の手順で不合格にしてください。このツールはテストの成否を判定しません。
- **Playwright:** `json` レポーターで出力します。`forbidOnly` も有効にしてください。
- **レポートを出せないプロジェクト:** 静的解析、アーキテクチャ規則、ミューテーションテストは、レポートの指定を省けます。省いた判定は、合格ではなく「対象なし」と理由を出します。Error Prone のようにビルドを止める検査だけを使うときも、`sarif` を省きます。
- **CI:** 比較元のコミットが必要なため、履歴を取得します(GitHub Actions では `fetch-depth: 0`)。

### GitHub Actions

レポートを作った後の手順で、このリポジトリをアクションとして呼びます。ワークフローの例は[使い方](#4-pull-request-ごとに動かす)にあります。

版は[リリースの一覧](https://github.com/ymiyamoto63/quality-meter/releases)にあります。中身が変わらないことを確実にするには、`@<コミットの SHA> # v0.1.0` のように、その版のコミットを指定します。

承認者向けのレポートも作り、実行結果の成果物に残します。ジョブの要約から開けます。`pdf: true` を付けると PDF も残します。題名には pull request の題名を使います。1 回の実行で複数回呼ぶときは、`report-name` を変えてください。

形式検証の網羅性には、`command: verification` を付けます。`base` は要りません。`classpath: <クラスの場所>` も付けると、JBMC を入れて証明を実行し、結果を `verification/jbmc` に書きます。

要件の判定と証跡には、`command: requirements` と `evidence: <出力先>` を付けます。証跡の保管は、呼び出す側の手順で行ってください。

`actions/checkout` は `fetch-depth: 0` で実行します。Node.js は 22 以上が必要です。

## 既知の制約

- Vue の `v-model` などは、コンパイル時に作られた分岐も数えます。
- ESLint などのツール側の設定で規則を外す変更は検知しません。ArchUnit や dependency-cruiser の規則の中身、Vitest の対象ファイルの設定も同じです。これらも CODEOWNERS で保護してください。
- 別のファイルにある共通関数の中の検証は、数に含めません。
- 複数のテストを `test.each` にまとめたとき、検証の書き方も大きく変えると、テストの削除とみなすことがあります。例外で通してください。
- `typescript-eslint` 8.77 は TypeScript 7 に対応していないため、検証用アプリでは 6.0 を使っています。

## 開発

```bash
npm run typecheck
npm test
```

[examples/sample-app](examples/sample-app) は、Vue と Spring Boot(Java 25)の検証用アプリです。
