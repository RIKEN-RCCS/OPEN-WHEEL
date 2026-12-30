# テスト戦略

## 1. テスト構成の概要

OPEN-WHEELのテストは、次の階層(T1〜T5)に分かれる。

| 階層 | 検証すること | 道具 | ブラウザ |
|---|---|---|---|
| T1 サーバの単体・結合 | サーバだけで決まる結果、Socket.IO と HTTP の契約 | Mocha。結合テストには Socket.IO のクライアントを使う | 不要 |
| T2 クライアントのコンポーネント(ブラウザなし) | 1つの Vue コンポーネントの表示、入力、イベント、ストアとの連携 | Vitest + Vue Test Utils + happy-dom | 不要 |
| T3 クライアントのコンポーネント(ブラウザあり) | 実際のブラウザでないと確かめられない描画、レイアウト、フォーカス | Playwright のコンポーネントテスト(story 方式) | 必要 |
| T4 E2E | 利用者の作業の流れに沿って、画面の操作で全体を通すシナリオ(4章)と、ドラッグ&ドロップの当たり判定、ブラウザの API、実ジョブの実行 | Playwright | 必要 |
| T5 実在のリモート環境 | PBS、Gfarm、HPCI | Playwright。常時の CI の対象外 | 必要 |

- 同じ内容をコンポーネントの種別ごとに複製するテストは1つにまとめ、種別と項目の表からテストを生成する(データ駆動)。
- T2 の DOM の模擬環境は happy-dom とする(jsdom は SVG の `getBBox` を持たず、ワークフローのグラフに使えない)。happy-dom には実際のレイアウトがないため、座標からの要素の判定、ズーム・パンの変換、見た目の重なりは T2 では確かめられない。これらは T3 か T4 で確かめる。


| 種別 | 対象 | フレームワーク | ディレクトリ |
|------|------|--------------|------------|
| サーバーサイド単体テスト (UT、T1) | サーバーJSモジュール | Mocha + Chai + Sinon | `server/test/` |
| クライアントのコンポーネントテスト (T2) | Vue コンポーネント | Vitest + Vue Test Utils + happy-dom | `client/test/` |
| E2Eテスト (T4) | UI全体 | Playwright | `test/playwright/` |

---

## 2. サーバーサイド単体テスト

### 概要

- テストフレームワーク: Mocha + Chai + Sinon
- テストファイル: `server/test/app/` 以下（70ファイル超）
- SSH接続テストには `naoso5/openpbs` Dockerイメージをリモートホストとして使用

### 実行コマンド

```bash
npm run test -w server
```

これは以下を順番に実行する:
1. `setup.sh` — SSHテストサーバー（Docker）を起動、テスト用設定ファイルを生成
2. Mocha でテストを実行
3. `teardown.sh` — Dockerコンテナを停止・クリーンアップ

> **注意**: Dockerが起動している必要がある。数十分かかることがある。

### 特定ファイルのみを実行（デバッグ時）

```bash
cd server
npm run UT:setup
npx mocha test/app/core/specificModule.js
npm run UT:teardown
```

`only` モディファイアを使用して特定テストのみ実行することも可能だが、
最終チェック前に `only` を必ず削除すること。

### テストのディレクトリ構成

```
server/test/
├── app/
│   ├── core/          # コアロジックのUT（dispatcher, db, migrationHelper等）
│   ├── handlers/      # ハンドラのUT
│   └── utils/         # ユーティリティのUT
└── test_setting*.txt  # テスト用設定ファイル（gitignore）
```

### 新しい単体テストの書き方

```js
import { strict as assert } from "node:assert";
import { stub, restore } from "sinon";

describe("myModule", () => {
  afterEach(() => {
    restore();
  });

  it("should do something", async () => {
    // Sinonでモジュールをスタブ
    const stubFn = stub(dependency, "method").resolves("expected");

    const result = await myFunction("input");
    assert.equal(result, "expected");
    assert(stubFn.calledOnce);
  });
});
```

**注意点:**
- `assert.strict` または `assert` （strict mode）を使用する
- 非同期関数は `async/await` で書く
- `sinon.stub` → `sinon.restore` を `afterEach` で必ず呼ぶ
- `only` を本番テストに残さない（CI失敗の原因になる）

### テスト環境変数

| 変数 | 説明 | デフォルト |
|------|------|-----------|
| `WHEEL_TEST_REMOTEHOST` | テスト用リモートホスト名 | `testServer` |
| `WHEEL_TEST_REMOTE_PASSWORD` | リモートホストパスワード | `passw0rd` |
| `WHEEL_CONFIG_DIR` | WHEEL設定ディレクトリパス | setup.shが自動生成 |
| `NODE_ENV` | Node環境 | `test` |
| `WHEEL_LOG_LEVEL` | ログレベル | `OFF` |

---

## 3. クライアントのコンポーネントテスト(T2、T3)

### 概要

- テストフレームワーク: Vitest + @vue/test-utils + happy-dom(ブラウザは使わない)
- テストファイル: `client/test/` 以下。共通の処理は `client/test/helpers/`

### 実行コマンド

```bash
npm run test -w client
```

### ブラウザでのコンポーネントテスト(T3)

- 実際のブラウザでないと確かめられないもの(描画、レイアウト、アイコンの表示)を、Playwright のコンポーネントテスト(story 方式)で確かめる。WHEEL のサーバは使わない
- `test/playwright-ct/gallery/`: story を描画するギャラリーのページ(Vite で配信)。`window.mount({ story, props })` で story を Vuetify と store 付きで描画する
- `test/playwright-ct/stories/*.story.js`: story(テストする場面ごとの、コンポーネントを包む小さなコンポーネント)。story の ID は「ファイル名(`.story.js` を除く)/export 名」。サーバへの要求は `stories/sio.js` の `fakeServer` で差し替える
- `test/playwright-ct/*.spec.js`: テスト。`mount("dialogs/ImportDialog")` のように story を描画して確かめる。どのテストも、Vue の warning とキャッチされない例外が出ると失敗する(`test/playwright-ct/fixtures.js`)
- 設定: `test/playwright-ct.config.js`(ギャラリーの Vite のサーバを自動で起動する。ポートは `WHEEL_CT_PORT`、既定 5175)

```bash
cd test
npx playwright install chromium   # 初回のみ
npm run test:ct
```

---

## 4. E2Eテスト(T4)

### 概要

- テストフレームワーク: Playwright(Chromium)
- テストファイル: `test/playwright/` 以下。利用者の作業の流れに沿ったシナリオ(下の表)と、個別の確認
- WHEEL のサーバ(docker)に対して、画面を操作して確かめる。サーバへの接続は `test/playwright/fixtures.js` にまとめる

### シナリオ

各シナリオの操作は、すべて画面から行う(API で準備するのは、そのシナリオの確認の対象でない部分に限る)。シナリオどうしは独立させ、それぞれ新しいプロジェクトと新しいブラウザの文脈で始めるので、並列に実行できる。異常系(E1〜E4)では、利用者が誤りに気づける表示が出ることと、誤りを直した後に作業を続けられることを確かめる。

| シナリオ | ファイル | 目的 |
|---|---|---|
| S1 基本のワークフローの作成と実行(localhost) | `s1BasicWorkflow.spec.js` | 最も基本の利用の流れ(作って、実行して、結果を見て、元に戻す)を通す |
| S2 制御構造と階層 | `s2ControlFlow.spec.js` | 分岐、繰り返し、パラメータスタディ、入れ子の階層を含むワークフローの作成、実行、表示を通す |
| S3 リモートホストとジョブスケジューラ | `s3RemoteJob.spec.js` | リモートホストの登録から、ジョブの投入、結果の取得までを通す |
| S4 編集の操作 | `s4Editing.spec.js` | 作成以外の編集の操作と、取り消しを通す |
| S5 プロジェクトのライフサイクル | `s5ProjectLifecycle.spec.js` | プロジェクトの管理の操作を通す |
| S6 複数のクライアント | `s6MultiClient.spec.js` | 同じプロジェクトを複数のブラウザで開いたときの表示の同期を通す |
| S7 認証 | `s7Auth.spec.js` | 認証を有効にした構成で、ログインからの流れを通す |
| S9 ソースとビューア | `s9SourceAndViewer.spec.js` | ファイルのアップロードと、結果の表示を通す |
| E1 実行前の検証で止まるワークフロー | `e1Validation.spec.js` | 実行できない内容のワークフローを作ったときに、実行の前に止まり、利用者が直せることを通す |
| E2 実行中の失敗と、その後の回復 | `e2FailureRecovery.spec.js` | 実行中にタスクが失敗したときの表示と、利用者が直して実行し直す流れを通す |
| E3 許されない操作 | `e3ForbiddenOperations.spec.js` | その状態では許されない操作を受け付けず、ワークフローが壊れないことを通す |
| E4 リモート接続の失敗 | `e4RemoteFailure.spec.js` | リモートホストに接続できないときに原因が示され、直せば続けられることを通す |

S8 は欠番。

### 実行コマンド

```bash
cd test
npx playwright install chromium   # 初回のみ
npm run test:pw:start             # WHEEL、テスト用のリモートホスト、認証ありの WHEEL を起動し、使い捨ての SSH 鍵を登録
npx playwright test
npm run test:pw:stop
```

- 実在のリモート環境(Gfarm、HPCI-SS、富岳)が要るテストは `test/playwright/remote/`、任意のプロジェクトのインポートと実行(障害の再現テストの雛形)は `test/playwright/oneshot/` にあり、skip を指定して保存している。実行の手順は各ファイルの冒頭。
- Mac での手順は `TEST_GUIDE.md` の2章。

### テスト出力

| ディレクトリ | 内容 |
|------------|------|
| `test/playwright-results/` | 失敗時のスクリーンショットと trace(`npx playwright show-trace` で見る) |
| `test/playwright-report/` | CI での HTML レポート |

---

## 5. CI/CD（GitHub Actions）

### サーバーサイド単体テスト（`run_test.yml`）

```
トリガー: main以外の全ブランチへのpush
SSHテストサーバー: naoso5/openpbs（port 4000:22）
実行コマンド: npm run test（server/）
```

### クライアントのテストと E2E(`run_client_and_e2e_test.yml`)

```
トリガー: main と maintenance* 以外の全ブランチへのpush
client-test: npm run test -w client(T2)、npm run test:ct(T3、test/ で実行)
playwright : test/compose.yml の wheel、wheel_release_test_server、wheel_auth を起動し、使い捨ての SSH 鍵を登録して npx playwright test(T4)
失敗時のアーティファクト: playwright-report、playwright-results、WHEEL のコンテナのログ(T4)、playwright-ct-report、playwright-ct-results(T3)
```

### main への PR(`ci.yml`)

```
トリガー: main への PR
呼び出すもの: run_test.yml、run_test_windows.yml、run_client_and_e2e_test.yml
カバレッジ: T1(c8、サーバ)、T2、T3 と T4 のクライアント(合算)をそれぞれ測り、実行されない行か分岐の数が base より増えたら失敗する
マージの可否: ci-ok(すべてのジョブが成功したときだけ成功する)
```

カバレッジの測り方と比べ方は `test/coverage-tools/README.md`。

---

## 6. トラブルシューティング

### UT: Docker が起動しない

```bash
docker info
```

### UT: SSHテストサーバーへの接続失敗

```bash
ssh-keygen -R 127.0.0.1
ssh-keygen -R '[127.0.0.1]:4000'
```

### E2E: コンテナが起動しない、ポートが使われている

```bash
cd test
docker compose down
lsof -i :8089 -i :8090 -i :8000
```

### E2E: Chromium が見つからない

```bash
cd test
npx playwright install chromium
```
