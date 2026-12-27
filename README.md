# groupware-lab

ユーザーにしかできないこと以外をすべて AI（Claude Code）に任せて、グループウェアを開発する学習・検証用のプロジェクトです。

作るものは、予定・設備、コミュニケーション、情報共有・文書、勤怠の機能を備えたマルチテナント型の Web グループウェアです。詳しくは[要求定義](docs/requirements.md)を参照してください。

## 進め方

Plan、Issue 作成、実装、テスト、PR 作成、レビュー、レビュー反映、マージまでを AI が自律的に進めます。ユーザーは、判断が必要なときや情報が足りないときの確認に答え、ユーザーにしかできない操作を行います。

```mermaid
flowchart TD
    U["ユーザー"]
    L["司令塔（Opus）<br/>タスク分けの手配・進捗管理・作業記録"]
    T["タスク担当（Opus）<br/>設計・実装結果の確認・PR・マージ"]
    S["実装担当（Sonnet）<br/>実装・単体テスト"]

    L -->|確認事項| U
    U -->|回答| L
    L -->|タスクを割り当て| T
    T -->|結果を報告| L
    T -->|実装を依頼| S
    S -->|実装結果| T
```

1. 司令塔の依頼を受けたサブエージェントが、全体をタスクに分けてタスク一覧に書き出します。
2. 司令塔がタスク一覧を確認してコミットします。
3. 司令塔が各タスクをサブエージェントに割り当てます。
4. タスク担当が設計し、実装担当が実装します。タスク担当は結果を確認し、レビューを経てマージします。
5. 司令塔が進捗とタスク間の整合性を確認し、作業記録を残します。

司令塔は進捗管理に専念し、ほかの作業をサブエージェントに任せることで、コンテキストの増加を抑えます。

## 開発の始め方

### 必要なもの

- Node.js 24（24.14.0 以上）
- npm 11.10 以上（Node.js 24.14.1 以降に付属）

### 準備と起動

```bash
npm ci
cp .env.example .env   # 任意。port を変えるときだけ
```

### 起動とログイン

API は DB を使うため、先に local の AWS 環境（Floci）を起動します。Docker、terraform 1.14 以上、AWS CLI v2 が必要です。

```bash
npm run local -- up                                       # 起動。接続情報を .env.local に作る
npm run local -- exec --ops -- npm run ops -- bootstrap   # DB の user と共通 DB を作る（初回だけ）
npm run local -- exec -- npm run ops -- migrate           # table を最新にする（master を取り込んだ後も実行する）
npm run local -- exec -- npm run ops -- seed              # 見本のテナントとユーザーを作り、パスワードを表示する
```

2 つの terminal で、API と画面をそれぞれ起動します。

```bash
npm run local -- exec -- npm run dev:api   # http://127.0.0.1:3000
npm run local -- exec -- npm run dev:web   # http://127.0.0.1:5173
```

画面を開き、`seed` が表示したテナントコード（`alpha` か `beta`）、ログイン ID（`admin` か `member`）、パスワードでログインします。「API に接続しました」と表示されれば、準備は完了です。

- パスワードは `seed` のたびに乱数で作り、1 回だけ表示します。どこにも保存しません。忘れたら `seed` をもう一度実行してください（前のパスワードと session は使えなくなります）。
- `seed` は local 以外では動きません。
- URL は `localhost` ではなく `127.0.0.1` で開いてください。違うとログインが 403 になります。Safari では cookie が保存されないため、Chrome か Firefox を使ってください。

### local の AWS 環境（Floci）

```bash
npm run local -- app                         # AWS と同じ image を ECS と ALB で起動
npm run local -- down                        # 停止（データは残る）。消すときは destroy
```

**AWS CLI と terraform は、必ず `npm run local -- aws ...` / `npm run local -- terraform ...` で実行します。** 接続先が Floci であることを確認してから実行します。詳しくは[local 環境](docs/design/detail/local-floci.md)を参照してください。

### 共通コマンド

| コマンド | 内容 |
|---|---|
| `npm run check` | 次の 4 つ（`format:check`、`lint`、`typecheck`、`test`）をまとめて実行 |
| `npm run format` / `format:check` | Prettier で整形 / 整形の確認 |
| `npm run lint` | ESLint（`lint:code`）と import の境界の検査（`lint:deps`） |
| `npm run typecheck` | 型チェック |
| `npm test` / `npm run test:watch` | 単体テスト（DB は不要） |
| `npm run local -- exec --ops -- npm run test:db` | DB を使うテスト（テナントの分離を含む） |
| `npm run local -- exec --ops -- npm run test:s3` | S3（Floci）への送受信のテスト。CI では動かない |
| `npm run build` | 画面の build |
| `npm run gallery -w @groupware-lab/web` | 共通部品の見本を build して表示（本番の build には含まれない） |

PR では CI が同じ検査に加えて、秘密情報、依存、terraform などを検査します。詳しくは [CI の設計書](docs/design/detail/ci.md)を参照してください。

### 依存を追加するとき

- `npm install <package> -w @groupware-lab/{web,server,contract}` で、使う workspace に追加します。開発用の道具は `npm install -D <package>` で root に追加します。
- 依存 package の install 時の script は実行しません（`ignore-scripts`）。script がないと動かない package は、そのままでは使えません。
- 公開から 3 日未満の版は install できません（`min-release-age`）。
- `package-lock.json` が競合したら、手で直さず、`master` 側の lockfile を採ってから `npm install --package-lock-only` で作り直し、`npm ci` で確かめます（rebase 中は `git checkout --ours package-lock.json` が `master` 側です）。

### 置き場所

| directory | 内容 |
|---|---|
| `apps/web` | 画面（React） |
| `apps/server` | API（Hono）。外部の client は `src/platform/` だけが使う |
| `packages/contract` | 画面と server で共有する入出力の定義 |
| `tools/lint` | lint の規則とそのテスト |
| `infra` | terraform（`modules/`、`bootstrap/`、`envs/`）。AWS の構成と手順は [aws-infrastructure.md](docs/design/detail/aws-infrastructure.md) |
| `scripts/local` | local の AWS 環境を操作する道具 |

`lint:deps` の対象には、`scripts/` と、まだない `e2e/` も含めています。直下にほかの code の directory を足す場合は、`lint:deps` の対象にも足します。

詳しい構成と依存の向きは[基本設計書](docs/design/basic-design.md) 8 章を参照してください。

## 開発ルール

- 機能ごとに Issue を分け、1 つの Issue に 1 つの PR を対応させます。PR が大きくなりすぎないよう、Issue を適宜細かく分けます。
- 作業 branch は `master` から作り、PR も `master` に向けます。
- PR の本文に `Close #{Issue番号}` を入れ、マージ時に Issue を閉じます。
- マージコミットは作らず、squash merge で履歴を一直線に保ちます。
- Terraform の plan / apply は、ローカルの Floci に対しては AI が、AWS の dev / prod に対してはユーザーが実行します。

AI 向けの詳しいルールは [CLAUDE.md](CLAUDE.md) にあります。

## ドキュメント

| 文書 | 保存先 | 状態 |
|---|---|---|
| 要求定義 | [docs/requirements.md](docs/requirements.md) | 確定 |
| プロンプト履歴 | [docs/prompts.md](docs/prompts.md) | 自動で追記 |
| タスク一覧 | [docs/tasks.md](docs/tasks.md) | 随時更新 |
| 作業記録 | [docs/work-log.md](docs/work-log.md) | 随時更新 |
| 基本設計書 | [docs/design/basic-design.md](docs/design/basic-design.md) | 作成済み（構成、技術選定、DB の分離方式） |
| 基本設計: データモデル | [docs/design/data-model.md](docs/design/data-model.md) | 作成済み |
| 基本設計: 認証・認可 | [docs/design/auth-and-permissions.md](docs/design/auth-and-permissions.md) | 作成済み |
| 基本設計: API と処理の規則 | [docs/design/api-conventions.md](docs/design/api-conventions.md) | 作成済み |
| 基本設計: 画面と機能の一覧 | [docs/design/screens-and-features.md](docs/design/screens-and-features.md) | 作成済み |
| 詳細設計書 | [docs/design/detail/](docs/design/detail/) | 一部作成（local 環境、CI、画面の共通部品、コンテナ、テナントの分離、監査ログ、認証、AWS） |
| 結合テスト仕様書（Excel） | `docs/test/integration-test-spec.xlsx` | 未作成 |
