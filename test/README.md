# E2E テスト (Playwright)

このディレクトリには、Playwright による E2E テスト (T4) と、クライアントのコンポーネントを実際のブラウザで確かめるテスト (T3) があります。テストの階層 (T1〜T5) とシナリオの一覧は `documentMD/design/testing.md` にあります。

| パス | 内容 |
|------|------|
| `playwright/*.spec.js` | シナリオ (S1〜S9、E1〜E4) と個別の確認 |
| `playwright/fixtures.js` | サーバへの接続 (テストデータの準備と後片付け) |
| `playwright/workflowScreen.js` | ワークフロー画面の操作の共通処理 |
| `playwright/remote/` | 実在の環境 (Gfarm、HPCI-SS、富岳) が要るテスト。skip で保存 |
| `playwright/oneshot/` | 任意のプロジェクトのインポートと実行 (障害の再現テストの雛形)。skip で保存 |
| `playwright/fixtures/` | テストで使うプロジェクトのアーカイブ |
| `register-test-key.sh` | WHEEL のコンテナの ssh-agent とテスト用のリモートホストに、使い捨ての SSH 鍵を登録する (`npm run test:pw:start` が実行する) |
| `compose.yml` | テストで使うコンテナ (WHEEL、テスト用のリモートホスト、認証ありの WHEEL) |
| `wheel_config/`、`wheel_config_auth/` | コンテナの WHEEL の設定 |
| `playwright-ct/` | クライアントのコンポーネントを実際のブラウザで確かめるテスト (T3)。サーバは使わない |
| `playwright-ct.config.js` | T3 の設定 (ギャラリーのページを Vite で配信する) |

## 実行

```bash
cd test
npx playwright install chromium   # 初回のみ
npm run test:pw:start
npx playwright test
npm run test:pw:stop
```

### 動画を撮る

通常は動画を撮りません(スクリーンショットと trace は、失敗したテストだけに残ります)。動画が必要なときは、環境変数 `WHEEL_PW_VIDEO` を付けて、撮りたいテストだけを実行します。

```bash
cd test
WHEEL_PW_VIDEO=1 npx playwright test s1BasicWorkflow.spec.js            # ファイルを指定
WHEEL_PW_VIDEO=1 npx playwright test -g "E2 failure during the run"     # テストの名前で指定
```

- 動画は、テストごとに `playwright-results/<テストの名前>/video.webm` に保存されます(成功したテストも含む)。
- 環境変数を付けなければ、設定は変わりません(撮らない)。
- 仕組み: `playwright.config.js` の `use.video` を、`WHEEL_PW_VIDEO` があるときだけ `"on"` にしています。この切り替えをやめて元に戻すには、`playwright.config.js` の `video: process.env.WHEEL_PW_VIDEO ? "on" : "off"` の行(とその上のコメント)を削除します(Playwright の既定は撮らない)。

### コンポーネントテスト (T3)

WHEEL のサーバは要りません。ギャラリーのページ (Vite) は自動で起動します。

```bash
cd test
npm run test:ct                       # 全件
npm run test:ct -- dialogs.spec.js    # ファイルを指定
```

- story (`playwright-ct/stories/*.story.js`) は、テストする場面ごとにコンポーネントを包んだものです。テストは `mount("<ファイル名>/<export 名>")` で story を描画します。
- どのテストも、Vue の warning とキャッチされない例外が出ると失敗します (`playwright-ct/fixtures.js`)。
- 結果は `playwright-ct-results/` に残ります (各テストのスクリーンショットと、失敗したテストの trace)。

詳しい手順、環境変数、トラブルシューティングは、リポジトリのルートの `TEST_GUIDE.md` の2章にあります。Mac で実行するときの注意も、同じ章にあります。
