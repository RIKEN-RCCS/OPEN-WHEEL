# テストのコードカバレッジ

クライアントのテスト(T2、Vitest)、ブラウザでのコンポーネントテスト(T3、Playwright)、E2E テスト(T4、Playwright)が、クライアントのどのコードを実行したかを計測します。サーバのコードは、サーバのテスト(T1)で計測します。E2E テストがサーバのどのコードを実行したかは数えません。通常のビルドとテストには影響しません(計測するときだけ有効になります)。

## 計測の方法
- **T2**: Vitest の istanbul のカバレッジ(`@vitest/coverage-istanbul`)を `coverage-output/client-ut/` に出力します(`client.sh`)。T4 のクライアントとは計装のしかたが違い、同じファイルの文や分岐の数え方が合わないので、T4 のレポートとは分けています。
- **T4 のクライアント**: `WHEEL_COVERAGE=1` でビルドすると、`vite-plugin-istanbul` がクライアントのコード(`client/src`)を計装します(`client/vite.config.ts`、Dockerfile の `WHEEL_COVERAGE` 引数)。`WHEEL_COVERAGE=1` で Playwright を実行すると、`playwright/fixtures.js` が、ページを離れるときとテストの終わりに `window.__coverage__` を集めて `coverage-output/client/` に保存します。`browser.newContext()` で作った別のコンテキストのページ(S6 の2つ目のブラウザ)は集めません。
- **T3**: `WHEEL_COVERAGE=1` で実行すると、ギャラリーの Vite のサーバ(`playwright-ct/vite.config.js`)が、T4 と同じ設定の `vite-plugin-istanbul` でクライアントのコードを計装し、`playwright-ct/fixtures.js` がテストの終わりに `window.__coverage__` を `coverage-output/client/` に保存します。`NODE_ENV=production` を付けて、.vue を T4 のビルドと同じようにコンパイルさせます(付けないと、開発用のコンパイルと HMR のコードのために、文や分岐の位置と数が T4 と合わず、合算できません)。このとき Vue は warning を出さないので、warning の確認のために T3 をもう一度、カバレッジなしで実行します。
- **まとめ**: `collect.sh` から呼ばれる `report.js` が、T3 と T4 のクライアントのカバレッジを1つにまとめ、`coverage-output/report/` に出力します。計装が同じなので、同じファイルの文や分岐は重ねて数えられます。コンテナの中のパス(`/usr/src/...`)は、このリポジトリのパスに置き換えます。

計測用の設定は `compose.coverage.yml` にあり、`compose.yml` に重ねて使います。

## 実行
```bash
cd test
npm run test:coverage                                  # T2 と T4 の全テスト
npm run test:coverage -- s1BasicWorkflow.spec.js       # T4 は一部のテスト(T2 は全テスト)
```
- T4 の結果は `coverage-output/report/index.html`(ファイルごとの表示)、`coverage-final.json`(全データ)、`coverage-summary.json`(ファイルごとの割合)です。T2 の結果は `coverage-output/client-ut/`(`index.html` と `coverage-summary.json`)です。
- T2 だけを測る: `bash coverage-tools/client.sh`
- T4 の集計だけをやり直す: `node coverage-tools/report.js coverage-output`
- サーバのテスト(T1、mocha)のカバレッジは含みません。`npm run testCoverage -w server`(テスト用のリモートホストの準備も含む)で別に測れます。結果は `server/coverage/` に出力されます(設定は `server/.c8rc.json`)。

## CI
main への PR では、`.github/workflows/ci.yml` が、サーバのテスト(T1、Linux、c8)と、クライアントのテスト(T2)と、ブラウザで動くクライアント(T3 と T4 を合わせたもの)のカバレッジを、それぞれ測ります。テストで実行されなかった行(lines)か分岐(branches)の数が base より増えていたら、そのジョブが失敗します(`.github/scripts/coverageGate.mjs`)。割合ではなく数で比べるのは、テストで実行されていたコードを削除すると、テストされないコードが増えていなくても割合が下がるためです。テストの無いコードを追加したり、コードを残したままテストを削除(または skip)したりすると、数が増えます。
- base のテストは再実行しません。PR が main にマージされると、`coverage_store.yml` が、その PR の CI で測った値を `coverage-data` ブランチに保存します(`server-ut/<コミット>.json`、`client-ut/<コミット>.json`、`client-browser/<コミット>.json`)。PR は、base かその祖先のうち、値が保存されている最も新しいコミットと比べます。`coverage-data` ブランチがまだ無いときや、値が見つからないときは、警告を出して通します。
- 値を保存するのは、PR の内容がマージコミットと同じ(PR が main の最新に追従していた)場合だけです。
- 非同期の処理のために、カバレッジは実行ごとに少し揺れることがあるため、実行されなかった行と分岐の数の増加を、サーバのテストではそれぞれ 5 まで、T3 と T4 のクライアントではそれぞれ 10 まで許容します。T2 はサーバを使わず、毎回同じ値になるので、増加を許容しません(`run_test.yml` と `run_client_and_e2e_test.yml` の `MAX_INCREASE`)。
- マージの可否は `ci-ok` ジョブだけで判断します(リポジトリの ruleset で required status check に指定します)。`ci-ok` は、すべてのジョブが成功したときだけ成功します。
- T4 のレポート(HTML)は、CI の artifact `coverage-e2e-report` から取得できます。関門で失敗したときも残ります。T1 の artifact `coverage-server-ut` の `coverage-summary.json` には、ファイルごとの数があります。
- `coverage-data` の `e2e/` には、T4 でサーバも合算していたころの値があります。数え方が違うので、今の関門では使いません(T3 と T4 のクライアントを合わせた `client-browser/` と比べます)。

## 注意
- 計測用のイメージ(`wheel_e2e_test_coverage`)は、通常のイメージ(`wheel_e2e_test`)とは別に作られます。
- 一度も読み込まれなかったファイルは、レポートに出てきません(0% として表示されるのではなく、一覧に載りません)。
- 実行回数は、同じ画面のデータを複数回保存する場合に重複して数えられます。実行されたかどうか(0 か 1 以上か)で判断してください。
- .vue のテンプレート部分は、T4(ブラウザで動く計装済みのクライアント)だけが計測します。T2 の istanbul は、.vue のスクリプト部分と .js だけを計測します。
- .vue の行番号は、ソースマップで戻すとビルドによってずれることがあります。別のビルド(たとえば別のブランチ)の計測と比べるときは、行ではなく、計装された後のコードの文(`statementMap` の位置と、その位置のコードの文字列)で照合してください。
