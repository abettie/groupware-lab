# CI

## 1. 目的と結論

PR ごとに、品質の低下と秘密情報の混入を GitHub Actions で自動で確認する。GitHub の必須 check は `ci-ok` の 1 つだけにする。

- 定義: `.github/workflows/ci.yml`（PR）、`.github/workflows/secrets-master.yml`（`master` への push）
- 検査の中身は `.github/scripts/` に置き、手元でも実行できる。
- `permissions` は `contents: read` 以下。秘密情報を使わず、外部の action は commit SHA で固定する。
- `master` への直接の push（司令塔の文書）は PR の CI を通らないので、秘密情報の検出だけを実行する。

## 2. 流れ

```mermaid
flowchart LR
    PR["PR"] --> C["check"]
    PR --> S["secrets"]
    PR --> D["deps"]
    PR --> W["workflows"]
    PR --> I["image"]
    PR --> T["detect"]
    T -->|"terraform=true"| TF["terraform"]
    T -->|"db=true"| DB["db-test"]
    C & S & D & W & I & T & TF & DB --> OK["ci-ok<br/>（必須 check）"]
```

## 3. job

| job | 検査 | 失敗の条件 | 手元での実行 |
|---|---|---|---|
| `check` | 整形、lint、型、単体テスト、build | どれかが失敗 | `npm run check`、`npm run build` |
| `secrets` | その branch の全履歴（merge commit の差分を含む）、commit message、現在の file（`*.xlsx` は展開、`package-lock.json` を含む）の秘密情報と AWS アカウント ID（gitleaks） | 検出、壊れた xlsx、shallow clone、`.gitleaksignore` がある | `.github/scripts/scan-secrets.sh` |
| `deps` | lockfile の取得元と hash、署名、既知の脆弱性 | registry.npmjs.org 以外、sha512 なし、別名、`.npmrc` が root 以外にある・許可しない行がある、署名の不一致、high 以上 | `.github/scripts/check-lockfile.sh`、`npm audit signatures`、`npm audit` |
| `workflows` | actionlint、zizmor、shellcheck、`ci-ok` の `needs` の漏れ | 指摘がある | `actionlint`、`zizmor --offline .github`、`shellcheck .github/scripts/*.sh` |
| `image` | image の build、中身と起動と停止の確認、trivy（HIGH 以上の脆弱性と秘密情報。修正版のないものは除く） | 確認の失敗、指摘、`.trivyignore*`・`trivy.yaml`・`trivy.yml`・`trivy-secret.yaml`・`trivy-secret.yml` がある | `docker build -f apps/server/Dockerfile -t app:ci .`、`.github/scripts/image-check.sh app:ci` |
| `detect` | `terraform` と `db-test` の対象の有無 | `infra/` の外の `.tf`、`*.tf.json`、`apps/server/test/` に file があるのに `test:db` がない | `.github/scripts/detect-targets.sh` |
| `terraform` | `fmt`、`validate`、`terraform test`（mock だけ）、trivy（HIGH 以上） | 形式の違い、テストの失敗、mock を使わないテスト、lock file の不足や不一致、指摘、`.trivyignore*`・`trivy.yaml`・`trivy.yml`・`trivy-secret.yaml`・`trivy-secret.yml` がある | `.github/scripts/terraform-check.sh` |
| `db-test` | PostgreSQL を使うテスト | テストが失敗 | `npm run test:db`（`PG*` を指定） |
| `ci-ok` | 全 job の結果 | 成功でない job がある（4 章の例外を除く） | - |

- ツールは `.github/scripts/install-tool.sh <tool> <directory>` で、sha256 を照合して取得する（linux x86_64 専用）。
- `terraform` は AWS の認証情報を使わず、AWS に対する plan / apply をしない。`terraform test` は mock provider だけを使う（[AWS の構成](aws-infrastructure.md) 9 章）。どの root module からも使われない `.tf` は、validate していないことを警告する。

秘密情報の検出には、次の範囲は含まれない。

- pdf、画像などの binary と、xlsx に埋め込まれた file の中身と、gitleaks が既定で除外する path（`node_modules/`、`vendor/` など）
- `*.xlsx` と `package-lock.json` の過去の版（現在の file だけを調べる）
- `[skip ci]` を付けた `master` への push（検査が動かないので、使わない）

## 4. 対象がないとき

`detect` が対象なしと判定した `terraform` と `db-test` は skipped になる。`ci-ok` はこの場合だけ skipped を許し、log と summary に「対象なし（未検査）」と出す。

次の約束を守る。T-08 の約束は `apps/server/test/` と `apps/server/vitest.db.config.ts` で実装した。

| タスク | 約束 |
|---|---|
| T-06 | `.tf` は `infra/` に置く。root module には `.terraform.lock.hcl` を commit し、`linux_amd64` の hash を含める（`terraform providers lock -platform=linux_amd64`） |
| T-08 | DB を使うテストは `apps/server/test/` に置き、root の `package.json` の `test:db` で実行する |
| T-08 | 接続先は環境変数 `PGHOST`、`PGPORT`、`PGUSER`、`PGPASSWORD`、`PGSSLROOTCERT`（ある場合は TLS）から読む |
| T-08 | DB の user は superuser でない（`CREATEDB`、`CREATEROLE` だけ）。RDS の master user と条件を合わせる。`postgres` と `template1` の所有者もこの user にする |
| T-08 | migration の日時の順序と、「空の DB への全適用」と「`master` の状態からの追加適用」の結果の一致の確認を `test:db` に入れる（`db-test` は全履歴を取得する） |
| T-08 | 実行されたテストが 0 件のときと、skip があるときは失敗にする |
| T-08 | `PGUSER` は準備だけに使う。分離と認可のテストは、本番と同じ手順で作ったテナントごとのアプリ用 user で接続する |
| T-08 | 拒否のテストは、権限エラーの code まで確認する |

## 5. 判断と対処

### 依存の脆弱性

`npm audit` は **high 以上で失敗**させる。T-08 で入れる開発用の drizzle-kit には moderate が残る見込みのためである。production の依存も同じ基準にする。moderate 以下は log に出る。修正版のない high が出たら、検査を弱めずに司令塔へ報告する。

### lockfile の検査

`inBundle` の package（親の tarball に同梱され、取得元の記録がないもの）は失敗にする。lockfile の値を偽って検査を外せるためである。必要な依存が出たら、扱いを見直す。

### 誤検出

| 道具 | 例外の書き方 |
|---|---|
| gitleaks | `.gitleaks.toml` に path と理由を書く。inline の `gitleaks:allow` は無効。`.gitleaksignore` は使わない |
| trivy | 対象の行に `#trivy:ignore:<ID>` と理由を書く |

例外の追加と検査の設定の変更は、PR のレビューで確認する。

### 秘密情報を push してしまったとき

1. **最初に、その値を失効させる**（無効化と再発行）。public リポジトリでは、push した時点で漏れたとみなす。
2. その後で、履歴から消すかを決める。消しても、fork や cache には残ることがある。

`secrets` は branch の履歴も調べる。後の commit で値を消しても失敗するので、値を含む commit を branch から取り除く。検出を消すために `.gitleaks.toml` を緩めない。

### ツールの更新

| 対象 | 方法 |
|---|---|
| npm の依存、GitHub Actions | Dependabot（月 1 回、公開から 7 日後） |
| `install-tool.sh` のツール | version、URL、sha256 を手で直す。sha256 は配布元の checksum と照合する |
| `apps/server/Dockerfile` の base の image | Dependabot（Node.js の major は上げない） |
| `db-test` の PostgreSQL の image | tag と digest を手で直す |

- npm の major の版は設計で選んでいるので、Dependabot では上げない。
- Dependabot の PR は、Issue を作らない例外とする。レビューと CI は通す。

### fork からの PR

public リポジトリなので、第三者の PR で code が実行される前提にする。

- `pull_request_target` と repository の secrets を使わない。token は読み取りだけで、checkout に残さない。
- fork の PR は `.github/` も書き換えられる。CI の成功だけで merge せず、差分を確認する。
- 次の file は検査を弱められるので、変更があれば内容を確認する: `package.json` の scripts、`.npmrc`、`.gitleaks.toml`、`.gitattributes`、`eslint.config.js`、`tools/lint/`、`vitest.config.ts`
- merge は `gh pr merge --squash --match-head-commit <レビューした SHA>` で行う。レビュー後に差し替えられた commit を merge しないためである。
- 初めての contributor の workflow は、内容を確認してから承認して実行する。

## 6. CI の必須化（U-2）の手順

ユーザーが GitHub の画面で設定する。この PR を merge した後に行う。AI の App を対象外にする範囲を狭めるため、ruleset を 2 つに分ける。

1. リポジトリの **Settings** → 左の **Rules** → **Rulesets** を開く。
2. **New ruleset** → **New branch ruleset** を選ぶ。名前は `master-history`、**Enforcement status** は **Active**、**Bypass list** は空のままにする。
3. **Target branches** の **Add target** で **Include default branch** を選ぶ。
4. **Restrict deletions** と **Block force pushes** だけにチェックを入れ、**Create** を押す。
5. もう 1 つ **New branch ruleset** を作る。名前は `master-ci`、**Enforcement status** は **Active** にする。
6. **Bypass list** の **Add bypass** で、AI が使う GitHub App（`abettie-claude-dev`）を **Always allow** で追加する。
7. **Target branches** は 3 と同じにし、**Require a pull request before merging** にチェックを入れる（**Required approvals** は 0）。
8. **Require status checks to pass** と **Require branches to be up to date before merging** にチェックを入れ、**Add checks** で `ci-ok`（提供元は **GitHub Actions**）だけを追加して、**Create** を押す。
9. **Settings** → **Actions** → **General** で、fork からの PR の承認を **Require approval for all external contributors** にし、**Workflow permissions** を **Read repository contents and packages permissions** にする。
10. 設定が終わったことを AI に伝える。AI は、文書の直接 push が通ることと、失敗する確認用の PR で `gh pr merge` が止まることを確かめる。

画面の表記は変わることがある。

### 設定した後の動き

| 操作 | 動き |
|---|---|
| CI の失敗、または branch が古い PR の merge | `gh pr merge` が止まる見込み（対象外の App では未確認。手順 10 で確かめる） |
| 司令塔による `docs/tasks.md` などの直接 push | App が対象外なので通る。秘密情報の検出だけが動く |
| App 以外（ユーザー本人も含む）の `master` への直接 push | 拒否される。必要なら `master-ci` の **Bypass list** に **Repository admin** も加える |
| `master` の削除、force push | 誰でも拒否される |

- **App は `master-ci` の対象外なので、CI の必須化は App の操作を完全には止めない。** `gh pr merge` に `--admin` を付けた場合や、API を直接呼んだ場合は、条件を満たさなくても merge できる可能性がある。AI は `--admin` と API による merge を使わない。
- `master` に push があるたびに、進行中の PR は古くなる。文書の push はまとめて行い、merge する PR の CI が動いている間は避ける。PR は 1 つずつ、rebase → CI → merge の順で進める。
