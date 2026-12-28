# テスト実行ガイド

## 概要

OPEN-WHEELのテストは以下の3種類があります。

| 種別 | 対象 | ディレクトリ |
|------|------|-------------|
| 単体テスト (UT) | サーバーサイドJS | `server/` |
| クライアントのテスト | Vue コンポーネント (Vitest、ブラウザなし) | `client/test/` |
| E2Eテスト | UI全体 (Playwright) | `test/playwright/` |

クライアントのテストは `npm run test -w client` で実行します。

---

## 1. 単体テスト (UT)

### 1.1 概要

- テストフレームワーク: [Mocha](https://mochajs.org/) + [Chai](https://www.chaijs.com/) + [Sinon](https://sinonjs.org/)
- テストファイル: `server/test/app/` 以下 (70ファイル超)
- テスト対象: サーバーコアロジック、ハンドラー、ユーティリティ
- SSH接続テスト用のリモートホストとして `naoso5/openpbs` Dockerイメージを使用

### 1.2 前提条件

- Node.js 24.x (LTS)
- Docker (SSHテストサーバー起動に必要)
- プロジェクトルートで `npm install` 済み

### 1.3 実行モード

| モード | コマンド | 説明 |
|--------|----------|------|
| ネイティブ | `npm run test` | Mochaをホストマシンで直接実行。SSHテストサーバーのみDockerで起動 |
| Docker | `npm run testDocker` | WHEELサーバーとテストをすべてDockerコンテナ内で実行 |
| カバレッジ | `npm run coverage` | ネイティブモードでカバレッジレポートを生成 |

### 1.4 ネイティブモード (ローカル実行)

```bash
npm run -w server test
```

内部では以下を順番に実行します:

1. `UT:setup` — `test/setup.sh` を実行
   - SSHテストサーバー (`wheel_release_test_server`) を Docker で起動
   - テスト用設定ファイル (`test/.env`) を生成
   - 接続先: `127.0.0.1:4000` (ローカル設定)
2. `UT:local` — Mocha でテストを実行
3. `UT:teardown` — `test/teardown.sh` でDocker停止・クリーンアップ

> **注意**: Dockerが起動している必要があります。

### 1.5 Dockerモード (ローカル実行)

```bash
npm run -w server testDocker
```

内部では以下を順番に実行します:

1. `UT:setupDocker` — `test/setup.sh test_setting_docker.txt` を実行
   - SSHテストサーバーをDocker Composeで起動
   - 接続先: `wheel_release_test_server:22` (コンテナ名解決)
2. `UT:docker` — WHEELコンテナ内でMochaを実行 (`server/test/compose.yml`)
3. `UT:teardown` — クリーンアップ

### 1.6 個別スクリプトを使った実行

セットアップとテストを分けて実行することもできます:

```bash
cd server

# ネイティブモード
npm run UT:setup
npm run UT:local
npm run UT:teardown

# 特定テストのみ
npm run UT:local -- --spec test/app/core/someModule.js

# Gfarmテストのみ実行
npm run UT:local-gfarm
```

### 1.7 GitHub Actions (CI)

#### Linux (`run_test.yml`)

ネイティブモードで実行。GitHub Actions サービスコンテナ (`naoso5/openpbs`) を SSHテストサーバーとして使用します。

```
トリガー: main以外の全ブランチへのpush
SSH テストサーバー: naoso5/openpbs (port 4000:22)
実行コマンド: npm run test (server/)
```

#### Windows (`run_test_windows.yml`)

WSL2 + Docker環境でDockerモードを実行します。

```
トリガー: main以外の全ブランチへのpush
環境: Windows Server 2022 + WSL2 (Ubuntu 22.04)
実行コマンド: docker compose run --build wheel_release_test (server/test/)
```

---

## 2. E2Eテスト

### 2.1 概要

- テストフレームワーク: Playwright (Chromium)
- テストファイル: `test/playwright/` 以下。利用者の作業の流れに沿ったシナリオ (`s1BasicWorkflow.spec.js` など。一覧は `documentMD/design/testing.md` の4章)
- docker で起動した実際の WHEEL を画面から操作します。モックは使いません。
- サーバへの接続 (テストデータの準備、後片付け) は `test/playwright/fixtures.js`、画面の操作の共通処理は `test/playwright/workflowScreen.js` にあります。

### 2.2 使うコンテナ (`test/compose.yml`)

| コンテナ | ポート | 用途 |
|---------|-------|------|
| `wheel` | 8089 | テスト対象の WHEEL (設定は `test/wheel_config/`) |
| `wheel_release_test_server` | 8000 (ssh) | テスト用のリモートホスト (PBS) |
| `wheel_auth` | 8090 | 認証を有効にした WHEEL (設定は `test/wheel_config_auth/`、利用者 `anonymous`) |

### 2.3 前提条件

```bash
npm ci                                # リポジトリのルートで
cd test
npx playwright install chromium       # 初回のみ
mkdir -p /tmp/WHEEL_TEST/shared && chmod 777 /tmp/WHEEL_TEST/shared
```

### 2.4 実行

```bash
cd test
npm run test:pw:start     # コンテナの起動と待機
npx playwright test       # 全件 (--headed で画面を見ながら実行)
npx playwright test s1BasicWorkflow.spec.js   # 1つのファイル
npm run test:pw:stop      # コンテナの停止
```

`npm run test:pw` は、起動・実行・停止をまとめて行います。

起動済みの別の WHEEL に対して実行するときは、`WHEEL_URL` (認証ありは `WHEEL_AUTH_URL`) で接続先を指定します。

```bash
WHEEL_URL=http://localhost:8080 npx playwright test
```

### 2.5 実在の環境が要るテスト (skip で保存)

以下は通常の実行ではスキップされます。使うときは `.skip` を外し、終わったら戻します。手順は各ファイルの冒頭にあります。

| ファイル | 内容 |
|---------|------|
| `test/playwright/remote/gfarmWorkflow.spec.js` | Gfarm の属性ビューア |
| `test/playwright/remote/hpciss.spec.js` | HPCI-SS、HPCI-SS-tar |
| `test/playwright/remote/jobScheduler.spec.js` | 富岳のバルクジョブ、ステップジョブ |
| `test/playwright/oneshot/runProject.spec.js` | 任意のプロジェクトのインポートと実行 (障害の再現テストの雛形) |

`remote/` のテストは、`test/playwright/remote/remote-e2e.env.example` を `remote-e2e.env` にコピーして接続先を設定し、`npm run test:pw:remote` で実行します。`remote-e2e.env` はコミットしません。

### 2.6 テスト実行時のログ

```bash
docker logs wheel     # WHEELアプリのログ
```

| ディレクトリ | 内容 |
|------------|------|
| `test/playwright-results/` | 失敗時のスクリーンショットと trace (`npx playwright show-trace <trace.zip>` で操作ごとの画面を見られる) |
| `test/playwright-report/` | CI での HTML レポート |

テストは `test/wheel_config/` をコンテナの設定として使います。実行後に `git status` で、このディレクトリが変わっていないことを確かめてください (途中で止めた場合、テストで作ったリモートホストが残ることがあります)。

### 2.7 GitHub Actions (CI)

#### クライアントのテストと E2E (`run_client_and_e2e_test.yml`)

```
トリガー: main と maintenance* 以外の全ブランチへのpush、main への PR (ci.yml から呼ばれる)
client-test: npm run test -w client (T2)、npm run test:ct (T3)
playwright : wheel、wheel_release_test_server、wheel_auth を起動して npx playwright test (T4)
失敗時のアーティファクト: playwright-report、playwright-results、WHEEL のコンテナのログ
```

#### main への PR (`ci.yml`)

単体テスト、Windows の単体テスト、クライアントのテストと E2E を呼び出し、すべて成功したときだけ `ci-ok` が成功します。単体テスト、T2、T4 は、それぞれカバレッジも測り、テストで実行されない行か分岐の数が base より増えていたら失敗します (`test/coverage-tools/README.md`)。

### 2.8 Mac で実行するとき

- Node.js は 24.x を使います。
- `npm ci` は `PUPPETEER_SKIP_DOWNLOAD=true npm ci` で実行します (依存の中の puppeteer が Chrome をダウンロードしようとして止まることがあるため)。ネイティブのモジュールをビルドすることがあるので、Xcode Command Line Tools と python3 を入れておきます。
- テストで使うイメージ (`naoso5/test-openpbs` など) は amd64 と arm64 の両方があり、WHEEL のイメージはホストのアーキテクチャで作られます。Apple Silicon でも Rosetta は要りません。
- 使うポートは 8089、8090、8000 (E2E のリモートホスト)、4000 (単体テストのリモートホスト) です。
- 単体テストと E2E は、どちらもテスト用のリモートホストのコンテナ `wheel_release_test_server` を使うので、同時に実行しないでください (Mac 以外でも同じです)。
- ssh を使うテストが `posix_spawnp failed` で失敗するときは、node-pty の `spawn-helper` に実行権が付いていません。`chmod +x node_modules/node-pty/prebuilds/darwin-*/spawn-helper` で直ります。

---

## 3. 環境変数一覧

### 単体テスト (server/test/.env で管理)

| 変数 | 説明 | デフォルト |
|------|------|-----------|
| `WHEEL_TEST_REMOTEHOST` | テスト用リモートホスト名 | `testServer` |
| `WHEEL_TEST_REMOTE_PASSWORD` | リモートホストパスワード | `passw0rd` |
| `WHEEL_CONFIG_DIR` | WHEEL設定ディレクトリパス | (setup.shが自動生成) |
| `NODE_ENV` | Node環境 | `test` |
| `WHEEL_LOG_LEVEL` | ログレベル | `OFF` |

### E2Eテスト

| 変数 | 説明 | デフォルト |
|------|------|-----------|
| `WHEEL_URL` | テスト対象の WHEEL の URL | `http://localhost:8089` |
| `WHEEL_AUTH_URL` | 認証ありの WHEEL の URL | `http://localhost:8090` |
| `WHEEL_TEST_LOGIN_PASSWORD` | 認証ありの WHEEL の `anonymous` のパスワード | `WheelTest123!` |

---

## 4. トラブルシューティング

### UT: Docker が起動しない
```bash
# Dockerデーモンが起動しているか確認
docker info
```

### UT: SSHテストサーバーへの接続失敗
```bash
# known_hostsのエントリをクリア
ssh-keygen -R 127.0.0.1
ssh-keygen -R '[127.0.0.1]:4000'
```

### E2E: WHEELサーバーがタイムアウト
```bash
# サーバーの起動状態を確認
docker ps
curl http://localhost:8089
```

### E2E: コンテナが起動しない (port が使用中)
```bash
# 残留コンテナを停止
cd test
docker compose down
# またはポートを使用しているプロセスを確認
lsof -i :8089 -i :8090 -i :8000
```

### E2E: Chromium が見つからない
```bash
cd test
npx playwright install chromium
```
