# システム管理（システム管理者、テナントの管理）

- 対象: T-16（Issue #45、#46、#47、#48）。`platform/auth/system`、`platform/ops`、`control/tenants`、`packages/contract/src/system-auth.ts`、`packages/contract/src/tenant.ts`、`apps/web/src/features/system`
- 方式の理由は[認証・認可](../auth-and-permissions.md) 4 章と[基本設計書](../basic-design.md) 4.5 による

## 1. 結論

| 論点 | 結論 |
|---|---|
| テナントの利用者との分離 | table、cookie、session、API の path、context の型を分ける。互いの session は使えない |
| 最初のシステム管理者 | 運用者が ops で作る。設定用のリンクをメールで送り、パスワードはどこにも表示しない |
| アプリの権限 | API と worker は、システム管理者の追加、メールアドレスの変更、無効化とその取り消しができない（DB の権限で拒否する）。既存の管理者の認証の情報は書ける（3.1） |

## 2. 運用者の手順

```bash
npm run ops -- system-admin-create <ログイン ID> <メールアドレス>   # 作って、設定用のメールを送る
npm run ops -- system-admin-reset <ログイン ID>                    # 設定用のメールを送り直す
npm run ops -- system-admin-disable <ログイン ID>                  # 無効にする。すぐにログアウトされる
```

- メールは worker が送るので、worker が動いている必要がある。local では `npm run local -- mails` で見る。
- 固定の初期パスワードはない。リンクの期限は、初回が 72 時間、再設定が 1 時間である。
- 再設定では、リンクを使うまで今のパスワードと session が使える。乗っ取りが疑われる場合は、先に無効にする。無効にした人は元に戻せないので、別のログイン ID で作り直す。
- AWS での実行の方法は、T-44 と T-47 で決める。AWS では npm を通さず node で直接起動し、引数（ログイン ID、メールアドレス）が残る場所を確認する（T-44、T-47）。

## 3. システム管理者の認証

### 3.1 データ（共通 DB）

```mermaid
erDiagram
    system_admins ||--o| system_admin_credentials : "パスワード"
    system_admins ||--o| system_admin_tokens : "設定用のリンク"
    system_admins ||--o{ system_sessions : "ログイン中"
    system_admins {
        uuid id PK
        text login_id UK
        text email
        timestamptz disabled_at
    }
    system_admin_credentials {
        uuid system_admin_id PK, FK
        text password_hash
        uuid session_stamp
    }
    system_admin_tokens {
        uuid system_admin_id PK, FK
        text purpose "initial / reset"
        bytea token_hash UK "SHA-256"
        timestamptz expires_at
    }
    system_sessions {
        bytea token_hash PK "SHA-256"
        uuid system_admin_id FK
        uuid session_stamp
        timestamptz last_seen_at
        timestamptz expires_at
    }
```

- `system_admins` の区分は `readOnly` とし、アプリの DB user には参照だけを許す。共通 DB を使う処理に SQL injection があっても、システム管理者を足したり、メールアドレスを変えて再設定したりできないようにするためである。パスワードは別の table（`entity`）に置く。
- 既存の管理者のパスワード、token、session の table はアプリが書けるので、SQL injection があれば、既存の管理者の乗っ取りはこの権限では防げない。防げるのは、管理者の追加、メールアドレスの変更、無効化の取り消しである。
- 使えるリンクは 1 人に 1 つで、送り直すと前のものは使えなくなる。

### 3.2 API

| 操作 | API | 使える人 | 成功 |
|---|---|---|---|
| ログイン | `POST /api/system/auth/login` | 全員 | 204 と cookie |
| ログアウト | `POST /api/system/auth/logout` | システム管理者 | 204 |
| 本人の情報 | `GET /api/system/me` | システム管理者 | ログイン ID |
| リンクからの設定 | `POST /api/system/auth/password/set` | リンクを持つ人 | 204 |

- 再設定の申請の API は作らない。システム管理者の有無を推測される入口を減らすためである。
- 処理の順、回数の制限、見せかけの計算、hash の枠は、テナントの利用者のログイン（[認証](auth.md) 3〜5 章）と同じ部品を使う。接続元の回数と hash の枠は共有し、ログイン ID の回数は別に数える。
- 失敗は理由によらず 401 `invalid_credentials` とし、共通 DB の監査ログに残す。該当者がいる場合だけ ID を書く。
- ログイン ID の制限の開始は、監査ログの `system_auth.login_blocked` と、アプリケーションログの `system_login_blocked`（warn）に残す。運用者への通知は T-45 が後者を使って作る。
- 残る危険: ログイン ID を知る人は、失敗を繰り返して制限をかけ、ログインを妨げられる。使用中の session は切れない。`system_login_blocked` で気づける。

### 3.3 session

| 項目 | 値 |
|---|---|
| cookie | `__Host-system-session`。属性はテナントの利用者と同じ |
| 期限 | 最長 8 時間、操作なしで 30 分 |
| 数 | 1 人 5 件まで。超えたら古いものから消す |
| すぐに無効になる条件 | パスワードの設定、無効化 |

request ごとに、session、`disabled_at`、`session_stamp` を共通 DB で確かめる。`SystemContext` はテナントの DB の接続を持たない。

### 3.4 リンクからの設定

```mermaid
sequenceDiagram
    participant O as 運用者
    participant P as ops
    participant C as 共通 DB
    participant W as worker
    participant B as ブラウザー
    O->>P: system-admin-create
    P->>C: system_admins、監査ログ、job（1 つの transaction）
    W->>C: token の hash を保存、監査ログ
    W->>B: メール（/system/password/set#token=…）
    B->>C: token と新しいパスワード（API）
    Note over C: 1 つの transaction で、token の行を消し、<br/>hash と session_stamp を変え、session を消し、監査ログを残す
    W->>B: 設定を知らせるメール
```

## 4. ops の操作の監査ログ

- ops は、ops 用の DB user の接続から、アプリと同じ `ControlContext` を作り、`recordControlAudit` で記録する。`actor` は `ops` で、だれが実行したかは AWS の記録（CloudTrail）で確かめる。
- システム管理者の操作は、変更と同じ transaction で記録する。
- `migrate` は結果（件数と失敗の有無）を、`redrive-jobs` は戻した件数を、処理の後に記録する。`bootstrap`（table を作る前）、`jobs`（参照だけ）、`seed`（local 専用）は記録しない。
- `migrate` と `redrive-jobs` は処理と記録が別の transaction なので、処理だけが行われて記録が残らない場合がある。その場合は command が error になる。

| 操作名 | 内容 |
|---|---|
| `system_admin.created`、`system_admin.password_link_requested`、`system_admin.disabled` | システム管理者の作成、再設定、無効化 |
| `ops.migrated`、`ops.jobs_redriven` | migration、job の戻し |
