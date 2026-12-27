# コンテナ

- 対象: T-07（Issue #17）。`apps/server/Dockerfile`、`platform/http`、`infra/modules/api/`、`scripts/local/`（worker の service は `infra/modules/worker/`、T-14）
- 確認日: 2026-12-26（x86_64、WSL2、Floci 2.7.0）。AWS と arm64 では未確認

## 1. 1 つの image と 3 つの役割

API（画面を含む）、worker、ops を 1 つの image にし、起動する command で役割を選ぶ。

| 役割 | command | 内容 |
|---|---|---|
| API（既定） | `node apps/server/src/entry/api.ts` | API と画面の配信 |
| worker | `node apps/server/src/entry/worker.ts` | job を処理する（[非同期処理とメール送信](async-mail.md)）。設定がないと起動しない |
| ops | `node apps/server/src/entry/ops.ts <command>` | 1 回実行して終わる。command は[テナントの分離](tenant-isolation.md) 4 章。ECS では `provision` に固定した task を、EventBridge の rule が起動する（`infra/modules/ops/`） |

```mermaid
flowchart LR
    subgraph W["web（build する PC の CPU）"]
        W1["npm ci"] --> W2["画面の build"]
    end
    subgraph D["deps"]
        D1["server の production の<br/>依存だけを npm ci"]
    end
    subgraph R["実行用（node:alpine + openssl）"]
        R1["node_modules<br/>apps/server<br/>packages/contract<br/>web/"]
    end
    W2 --> R1
    D1 --> R1
```

- build の context は repository の root で、root の `.dockerignore` に書いたものだけを渡す。
- `packages/contract` は `node_modules` からの symlink のまま置く（Node.js は `node_modules` の中の `.ts` を実行できない）。
- npm、npx、corepack、yarn は消す。file の所有者は root で、実行する user（`node`）は書き込めない。root filesystem を read-only にしても動く。ECS の task は read-only にして、Linux の capability をすべて外す。
- 実行用の段階では `apk upgrade` を実行する。base の image（digest で固定）より後に出た OS の脆弱性の修正を入れるためである。
- Dockerfile に `HEALTHCHECK` は書かない（ECS は使わず、API の確認は ALB の target group が行う）。

## 2. 環境変数

| 変数 | 既定値 | image の値 | 内容 |
|---|---|---|---|
| `HOST` | `127.0.0.1` | `0.0.0.0` | 待ち受けるアドレス |
| `PORT` | `3000` | `3000` | 待ち受ける port |
| `API_TLS` | `on` | 指定なし | `off` にすると HTTP。`npm run dev:api` は `off` を指定する |
| `WEB_DIST_DIR` | なし | `/app/web` | 画面の build 結果。指定がなければ画面を配信しない |
| `APP_ORIGIN` | local だけ `http://127.0.0.1:5173` | 指定なし | 画面の origin。変更する request の `Origin` と比べる。AWS では必須で https だけ |
| `TRUSTED_PROXY_HOPS` | local だけ `0` | 指定なし | API の前の proxy の数。AWS では必須で `2`（[認証](auth.md) 6 章） |
| `DB_CONTROL_POOL_MAX`、`DB_LOGIN_POOL_MAX`、`DB_TENANT_POOL_MAX` | `2`、`2`、`4` | 指定なし | DB の接続の上限（[基本設計書](../basic-design.md) 4.4） |
| `FILES_BUCKET` | なし | 指定なし | ファイルの bucket。必須 |
| `S3_PUBLIC_ENDPOINT_URL` | なし | 指定なし | ブラウザーから見た S3 の endpoint。local では必須で `http://127.0.0.1:<port>` だけ。AWS では指定できない |
| `DB_CA` | なし | 指定なし | DB の CA 証明書（PEM の内容）。手元では代わりに `DB_CA_FILE`（file の path）を使う |

worker は、このほかに `DB_HOST`、`DB_PORT`、`AWS_REGION`、`FILES_BUCKET`、`MAIL_FROM`（送信元）、`APP_ORIGIN`（メールに書く URL の origin）が必要である。local の ECS では `infra/envs/local/app.tf` が渡し、`AWS_ENDPOINT_URL` は Floci が入れる。

worker の DB の接続の上限も、`DB_CONTROL_POOL_MAX`（既定 2）と `DB_TENANT_POOL_MAX`（既定 4）で変える。worker にログインの pool はない。

**DB の CA は `DB_CA` で渡す。** 証明書は公開してよい値で、環境ごとに違う（Floci は起動ごと、AWS は region ごとの RDS の CA）。image に入れずに terraform の変数で渡せば、同じ image をどの環境でも使え、CA の更新も task の入れ替えだけで済む。Floci では `npm run local -- app` が渡す。AWS では、T-44 が RDS の CA の file を terraform に置いて渡す。

## 3. 画面の配信

| request（GET と HEAD） | 応答 | `Cache-Control` |
|---|---|---|
| `/api`、`/api/*` | API。ない route は 404 | `no-store` |
| `/assets/*` | build した file。なければ 404 | `public, max-age=31536000, immutable`（404 には付けない） |
| そのほか | `index.html`（画面の深い link） | `no-cache` |

GET と HEAD 以外で API の route でないものは 404。`index.html` がない directory を指定すると、起動に失敗する。CSP などの header は全 route に付ける（[API と処理の規則](../api-conventions.md) 8 章）。

## 4. TLS と停止

- `API_TLS=on` では、起動のたびに `openssl` で自己署名証明書を作る。鍵は stdout で受け取り、disk に書かない。このための `child_process` は、`platform/http/certificate.ts` だけを lint の例外にした。
- 接続数と受信の時間の上限は、[認証](auth.md) 7 章に書いた。
- `keepAliveTimeout` は 65 秒にする。ALB の idle timeout（60 秒）より短いと、502 になることがある。

```mermaid
sequenceDiagram
    participant E as ECS / docker
    participant A as API（PID 1）
    participant C as ALB / client
    C->>A: request
    E->>A: SIGTERM
    A->>A: 新しい接続を断る
    A-->>C: 進行中の request の応答
    A->>A: idle になった接続を閉じる
    alt 25 秒以内に終わる
        A-->>E: 終了 code 0
    else 終わらない
        A->>C: 打ち切る
        A-->>E: 終了 code 1
    end
```

上限の 25 秒は、ECS の `stopTimeout`（30 秒）より短くしている。request を送っていない接続が残る場合も、25 秒で閉じる（終了 code は 0）。

stdout の読み手が消えていても終了する。log を書いた直後に `process.exit` を呼ぶと、log の library が書き込みを再試行し続けて終わらないためである。entry では `process.exit` を直接呼ばず、`entry/lifecycle.ts` の `exitAfterLog` を使う。最後の log の書き込みの結果を最大 200ms 待って終了する（API の通常の停止と打ち切り、worker の停止、捕まえていない例外）。

## 5. local での使い方

普段の開発は `npm run local -- exec -- npm run dev:api` を使う。AWS と同じ image の確認だけ、Floci の ECS と ALB で行う。

```bash
npm run local -- up           # 先に環境を起動する
npm run local -- app          # image を build して、API を ECS と ALB で、worker を ECS で起動する（ops は event で起動する）
npm run local -- app verify   # ALB 経由の応答、API と worker の task の権限、ops の起動、停止後の作り直しを確認する
npm run local -- up           # アプリの資源を消して、普段の構成に戻す
```

- URL は `http://127.0.0.1:{8080 + 100N}`。ALB の listener は HTTP、ALB からコンテナは HTTPS である。
- image の tag は `gwlab-N-app:<ID の先頭 12 桁>`。中身が同じなら task は入れ替わらない。古い tag は起動の後に、すべての image は `destroy` で消す。
- `up` と、`app_image` を指定しない `terraform apply` は、アプリの資源を消す。

### この方式を選んだ理由

| 方式 | 判断 |
|---|---|
| Floci の ECS と ALB | **選んだ。** task definition、task role、target group の health check、停止の猶予を、AWS と同じ terraform の module で確かめられる |
| Compose | 選ばない。AWS の定義と別の起動の定義が増え、ALB からの HTTPS や task role を確かめられない |
| 普段の開発でも image を使う | しない。変更のたびに image の build と task の入れ替えを待つことになり、`--watch` も使えない |

## 6. 実測

| 項目 | 値 |
|---|---|
| image の build（`--no-cache`。base の image と npm の cache はある） | 約 23 秒 |
| image の build（2 回目、変更なし） | 約 1 秒 |
| image の大きさ | disk 263 MB、圧縮後 65.6 MB |
| `docker run` から health check の成功まで | 約 1.4 秒 |
| API のコンテナのメモリー | 約 34〜45 MiB |
| 停止（request がないとき） | 約 1 秒 |
| `npm run local -- app`（ECS と ALB の作成から） | 約 85 秒（大半は ALB の作成の約 60 秒） |
| 同上（変更なし） | 約 16 秒 |
| `npm run local -- app verify` | 約 35 秒 |

## 7. 検査

`.github/scripts/image-check.sh <image>` が、image の中の file、実行する user と書き込みの権限、`ENV` と build の履歴、read-only での起動、SIGTERM の停止を確かめる。CI の `image` job は、続けて trivy で脆弱性と秘密情報を調べる。

依存 package の中の test などは、不要な file の検査の対象にしない（秘密情報らしい file は対象にする）。

## 8. 後のタスクへの引き継ぎ

| タスク | 内容 |
|---|---|
| T-44 | `DB_CA` に RDS の CA を渡し、`AWS_TARGET=aws` を指定する。ECS の role の信頼 policy に `aws:SourceAccount` などの条件を足す。deploy 済みの image の新しい脆弱性を定期的に検査する。AWS では `certificate_arn`、`alb_internal`、subnet、security group を dev と prod の値にする。execution role に ECR の権限を足す |
| T-47 | arm64 の build と起動は未確認。`--platform linux/arm64` で build し、`cpu_architecture` を `ARM64` にする |
