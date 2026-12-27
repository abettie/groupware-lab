# システム管理（システム管理者、テナントの管理）

- 対象: T-16（Issue #45、#46、#47、#48）。`platform/auth/system`、`platform/ops`、`control/tenants`、`control/audit-logs`、`packages/contract/src/system-auth.ts`、`packages/contract/src/tenant.ts`、`apps/web/src/features/system`
- 方式の理由は[認証・認可](../auth-and-permissions.md) 4 章と[基本設計書](../basic-design.md) 4.5 による

## 1. 結論

| 論点 | 結論 |
|---|---|
| テナントの利用者との分離 | table、cookie、session、API の path、context の型を分ける。互いの session は使えない |
| 最初のシステム管理者 | 運用者が ops で作る。設定用のリンクをメールで送り、パスワードはどこにも表示しない |
| アプリの権限 | API と worker は、システム管理者の追加、メールアドレスの変更、無効化とその取り消しができない（DB の権限で拒否する）。既存の管理者の認証の情報は書ける（3.1） |
| テナントの作成 | API は「作成待ち」を記録するだけ。DB の作成と最初の管理者の登録は、強い権限を持つ ops が行う |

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
| `tenant.created`、`tenant.suspended`、`tenant.resumed` | テナントの作成、停止、再開（`actor` はシステム管理者） |
| `tenant.provisioned`、`tenant.admin_link_requested` | 利用の開始、招待の再送。テナントのユーザーの ID は残さない |

## 5. テナントの API

| 操作 | API | 成功 | 主な失敗 |
|---|---|---|---|
| 一覧 | `GET /api/system/tenants` | 200。全件 | - |
| 作成 | `POST /api/system/tenants` | 201。作成待ちになる | 409 `tenant_code_taken` |
| 停止 | `POST /api/system/tenants/{tenantId}/suspend` | 200 | 409 `invalid_state`、`version_conflict` |
| 再開 | `POST /api/system/tenants/{tenantId}/resume` | 200 | 同じ |
| 監査ログ | `GET /api/system/audit-logs?limit=&cursor=` | 200。新しい順 | - |

- 返すのは、ID、コード、名前、状態、作成日、`version` だけである。最初の管理者の情報は、登録した後は返さない。
- 作成の入力は、コード、名前、最初の管理者の氏名、ログイン ID、メールアドレス。コードは後から変えられず、停止しても再利用できない。
- テナントを消す操作と、状態を直接指定する操作は作らない。
- 監査ログは、操作した人のログイン ID と、対象の表示名（テナントのコードか、システム管理者のログイン ID）を付けて返す。`limit` は既定 50、最大 100 で、`cursor` は `(occurred_at, id)` を base64url にしたもの（`platform/http` の `encodeCursor`、`decodeCursor`）。
- 作成、停止、再開のたびに、アプリケーションログに `system_tenant_created`、`system_tenant_suspended`、`system_tenant_resumed`（warn）を出す。運用者への通知は T-45 が使う。

## 6. テナントの作成

```mermaid
sequenceDiagram
    participant A as システム管理者
    participant API as API
    participant C as 共通 DB
    participant P as ops（provision）
    participant T as テナントの DB
    participant W as worker
    A->>API: コード、名前、最初の管理者
    API->>C: tenants（作成待ち、initial_admin）、監査ログ、job
    Note over C,P: worker が event を送り、rule が ops を起動する（9 章）
    P->>C: advisory lock、作成待ちの行を読む
    P->>T: DB の user、DB、migration、権限、検査
    P->>T: 管理者、ロール、監査ログ、招待の job（1 つの transaction）
    P->>C: 利用中にする、initial_admin を消す、監査ログ（1 つの transaction）
    W->>T: 利用中になったので、job を取り出す
    Note over W: 最初の管理者に招待のメールを送る（リンク、ログイン ID）
```

| 失敗した場所 | 状態 | 再実行したとき |
|---|---|---|
| DB の作成と migration の途中 | 作成待ち。使えない | 済んだ分を飛ばして続ける |
| 管理者の登録の途中 | 同じ。登録は取り消される | 登録からやり直す |
| 登録の後、利用中にする前 | 同じ | ログイン ID が既にあるので登録を飛ばし、利用中にする |
| 使われているテナントを作成待ちに戻した（`initial_admin` のログイン ID の人がいず、ほかのユーザーがいる） | 作成待ちのまま。何も変えない | 同じく失敗する。管理者を足さないためである |
| 招待のメールの送信 | 利用中 | job の再試行。届かなければ 7 章の再送 |

- API は「作成待ち」を記録するだけで、DB を作る権限を持たない。
- DB と user の名前は、共通 DB が作った tenant ID だけから決める。コードと名前は SQL の識別子に使わない。
- `initial_admin` は API が書いた値なので、ops は形式を検証し直してから使う。利用中にするときに消し、共通 DB に個人情報を残さない。
- `provision` が成功しない間は、`initial_admin`（個人情報）が共通 DB に残る。
- 同じコードの二重の作成は一意制約で、同時の `provision` は advisory lock で防ぐ。

## 7. 招待の再送

```bash
npm run ops -- tenant-admin-invite <テナントコード> <ログイン ID> [新しいメールアドレス]
```

- 利用中のテナントの、有効なテナント管理者にだけ送れる。まだパスワードがない人には初回の設定、ある人には再設定のメールが届く。
- 実行と同時に停止された場合、登録した job は再開するまで実行されない。停止中のテナントからは送らない。
- 共通 DB とテナントの DB の両方の監査ログに残す。先に共通 DB に残すので、途中で失敗すると共通 DB の記録だけが残る。もう一度実行すればよい。
- 招待先のメールアドレスの誤りは、そのテナントでパスワードを設定した人が 1 人もいない間だけ、3 つ目の引数で直せる。前のリンクはすぐに使えなくなり、まだ送っていない招待も新しい宛先に届く。訂正は、テナントの監査ログ `user.email_corrected` に残す。共通 DB の監査ログ、アプリケーションログ、error には、メールアドレスを出さない。
- だれかがパスワードを設定した後は直せない。誤った宛先の人が先に設定してしまった場合は、テナントを停止して、別のコードで作り直す。

## 8. 停止と再開

```mermaid
stateDiagram-v2
    [*] --> 作成待ち: 作成（システム管理者）
    作成待ち --> 利用中: provision（ops）
    利用中 --> 停止中: 停止（システム管理者）
    停止中 --> 利用中: 再開（システム管理者）
```

| 対象 | 停止中 | 再開した後 |
|---|---|---|
| ログイン | 401。存在しないテナントと同じ | できる |
| 既存の session | 次の request から 401。行は残す | 期限内なら使える |
| 初回の設定、再設定のリンク | 使えない | 期限内なら使える |
| job、定期実行、メール | 取り出さない | 続きから実行する |
| ファイルの送信と取得 | URL を発行しない。発行済みの URL は、期限（取得 5 分、送信 15 分）まで S3 が受け付ける | 続きから使える |
| DB と S3 のデータ | 残す | そのまま使える |

発行済みの署名付き URL は、S3 が利用者の状態を知らないので、すぐには止められない。期限を短くすることで抑える。

停止の時点で実行中の request と job は最後まで進み、メールが 1 通送られることがある。詳しくは[非同期処理とメール送信](async-mail.md) 3.3 と[テナントの分離](tenant-isolation.md) 3 章による。

## 9. ops の起動

```mermaid
flowchart LR
    API["API<br/>テナントを作成待ちで登録"] -->|"同じ transaction"| J[("共通 DB の job")]
    J --> W["worker"]
    W -->|"PutEvents<br/>（内容は常に空）"| R["EventBridge の rule"]
    R -->|"RunTask<br/>（rule の role）"| O["ops の task<br/>command は provision に固定"]
    O --> D[("DB の作成")]
```

- API と worker には、ECS の task を起動する権限も、ops 用の password を読む権限も与えない。worker にできるのは、決まった種類の event を送ることだけである。
- event にはテナントの情報を入れない。ops は、起動すると共通 DB の作成待ちの行を読む。rule の target の input は `{}` に固定し、event の内容を task に渡さない（ECS の target では input が task の上書きになる）。
- rule の role にできるのは、この task definition の起動と、その 2 つの role の引き渡しだけである。信頼するのは EventBridge のこの rule だけである。Floci はこの role を評価しないので、`infra/envs/dev/tests/ops.tftest.hcl` で定義を確かめ、実際の動作は T-52 で確認する。
- 作成の API は job の queue がないと失敗する。反映する前の環境では、先に `ops migrate` を実行する。
- 登録の直後に 1 回送り、作成待ちが残っている間は 10 分ごとに送り直す。event の消失や、ops の途中の失敗は、これで再実行される。
- 同時に動く `provision` は 1 つにする。専用の advisory lock を取れない task は、log `provision_skipped` を出して正常に終わる。取れた task は、作成待ちがなくなるまで一覧を読み直す（失敗したテナントは、その回では再び試さない）。終了の直前に登録された分は、10 分ごとの送り直しで処理する。
- ops 用の DB user の接続は 20 までにする（`bootstrap` が設定する）。
- `provision` は 10 分を超えると、log `ops_timeout` を出して失敗で終わる。続きは次の起動が処理する。
- 起動できない場合は、EventBridge の `FailedInvocations`、ops の log の `ops_failed`、`ops_timeout`、`ops_tenant_failed`、作成待ちが長く残っていることで分かる。監視は T-45 が作る。
- 失敗し続けて起動を止めるときは、rule を無効にする。その間は、ほかのテナントの作成も止まる。手順は T-47 で決める。
- `npm run local -- app` の構成では、作成すると自動で利用中になる。`npm run local -- exec` で API と worker を動かす普段の開発では、event を受ける rule がないので、`npm run local -- exec -- npm run ops -- provision` を手で実行する。
- `migrate`、`system-admin-create` などのほかの command は、運用者が実行する。起動の手順は T-47 で決める。

## 10. 画面

`apps/web/src/features/system`。テナントの画面と見分けられるように、ログインの前の画面には帯を、ログインの後はヘッダーに色を付ける。

```mermaid
flowchart LR
    M(["メールのリンク"]) --> P["パスワードの設定<br/>/system/password/set"]
    P -->|"設定"| L["ログイン<br/>/system/login"]
    L --> T["テナント管理<br/>/system/tenants"]
    T <--> A["監査ログ<br/>/system/audit-logs"]
    T --> C["作成の dialog"] --> CC["コード、ログイン ID、宛先の確認"] --> T
    T --> S["停止、再開の確認"] --> T
```

- 未ログイン、session 切れは `/system/login` に移り、ログインの後に元の画面へ戻る。戻り先は、システム管理のログインした後の画面に限る。
- テナントの画面とは、cache を分ける（query の key は `['system', …]`）。片方のログイン、ログアウト、session 切れで、もう片方は消えない。
- 作成は、テナントコード、最初の管理者のログイン ID とメールアドレスを確認してから送る。コードとメールアドレスは画面からは直せないためである（宛先の訂正は 7 章）。
- 作成待ちの行には操作を出さない。作成から 10 分以内の作成待ちがある間は、10 秒ごとに一覧を読み直す（画面が裏にあるときは止める）。読み直しは「操作なし 30 分」の期限（3.3）を延ばすため、時間を区切る。過ぎた後は、再読み込みを案内する。
