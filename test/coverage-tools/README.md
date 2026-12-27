# テストのコードカバレッジ

E2E テストが、クライアントとサーバのどのコードを実行したかを計測します。通常のビルドとテストには影響しません(計測するときだけ有効になります)。

## 計測の方法
- **クライアント**: `WHEEL_COVERAGE=1` でビルドすると、`vite-plugin-istanbul` がクライアントのコード(`client/src`)を計装します(`client/vite.config.ts`、Dockerfile の `WHEEL_COVERAGE` 引数)。テストが、画面の `window.__coverage__` を集めて `coverage-output/client/` に保存します。
- **サーバ**: WHEEL のコンテナを `NODE_V8_COVERAGE` 付きで起動し、V8 のカバレッジを取ります(`server/app` の下のみを集計)。`flushOnSignal.cjs` を `NODE_OPTIONS` で読み込み、テストの後に WHEEL に SIGUSR2 を送って書き出させます(Node は正常に終了したときにしか書き出さず、コンテナを止めると WHEEL は強制終了されるため)。
- **まとめ**: `report.js` が両方を istanbul の形式にまとめ、`coverage-output/report/` に出力します。コンテナの中のパス(`/usr/src/...`)は、このリポジトリのパスに置き換えます。

計測用の設定は `compose.coverage.yml` にあり、`compose.yml` に重ねて使います。

## 実行
```bash
cd test
npm run test:e2e:coverage                                    # 全テスト
npm run test:e2e:coverage -- --spec cypress/e2e/home.cy.js   # 一部のテスト
```
- `test:e2e` と同じく、実際の WHEEL のコンテナとテスト用のリモートホストを起動し、Cypress を実行し、最後にコンテナを止めます。
- 結果は `coverage-output/report/index.html`(ファイルごとの表示)、`coverage-final.json`(全データ)、`coverage-summary.json`(ファイルごとの割合)です。
- 集計だけをやり直す: `node coverage-tools/report.js coverage-output`
- モックを使うテスト(CI と同じ `test:e2e:mock:run:sequential`)で計測するときは、`COMPOSE_FILE=compose.yml:compose.coverage.yml` を付けてコンテナを起動し、`CYPRESS_COVERAGE=true` を付けてテストを実行した後、コンテナを止める前に `bash coverage-tools/collect.sh` を実行します。

## CI
main への PR では、`.github/workflows/ci.yml` が、サーバのユニットテスト(Linux、c8)と、モックを使う E2E テストのカバレッジを測ります。テストで実行されなかった行(lines)か分岐(branches)の数が base より増えていたら、そのジョブが失敗します(`.github/scripts/coverageGate.mjs`)。割合ではなく数で比べるのは、テストで実行されていたコードを削除すると、テストされないコードが増えていなくても割合が下がるためです。テストの無いコードを追加したり、コードを残したままテストを削除(または skip)したりすると、数が増えます。
- base のテストは再実行しません。PR が main にマージされると、`coverage_store.yml` が、その PR の CI で測った値を `coverage-data` ブランチに保存します(`server-ut/<コミット>.json`、`e2e/<コミット>.json`)。PR は、base かその祖先のうち、値が保存されている最も新しいコミットと比べます。`coverage-data` ブランチがまだ無いときや、値が見つからないときは、警告を出して通します。
- 値を保存するのは、PR の内容がマージコミットと同じ(PR が main の最新に追従していた)場合だけです。
- 非同期の処理のために、カバレッジは実行ごとに少し揺れることがあるため、実行されなかった行と分岐の数の増加を、サーバのユニットテストではそれぞれ 5 まで、E2E ではそれぞれ 10 まで許容します(`run_test.yml` と `run_cypress.yml` の `MAX_INCREASE`)。
- マージの可否は `ci-ok` ジョブだけで判断します(リポジトリの ruleset で required status check に指定します)。`ci-ok` は、すべてのジョブが成功したときだけ成功します。
- 計測したレポート(HTML)は、CI の artifact `coverage-e2e-report` から取得できます。

## 注意
- 計測用のイメージ(`wheel_e2e_test_coverage`)は、通常のイメージ(`wheel_e2e_test`)とは別に作られます。
- 一度も読み込まれなかったファイルは、レポートに出てきません(0% として表示されるのではなく、一覧に載りません)。
- 実行回数は、同じ画面を複数のテストで使う場合に重複して数えられることがあります。実行されたかどうか(0 か 1 以上か)で判断してください。
- サーバのユニットテストのカバレッジは `npm run testCoverage -w server`(テスト用のリモートホストの準備も含む)で測れます。結果は `server/coverage/` に出力されます(設定は `server/.c8rc.json`)。
