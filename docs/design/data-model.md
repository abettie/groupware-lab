# 基本設計: データモデル

- 作成日: 2026-12-26
- 位置づけ: [基本設計書](basic-design.md)の後半（1/4）。table の列と index の細部は、各機能の詳細設計書で決める

## 1. 結論

| 論点 | 結論 |
|---|---|
| 配置 | 共通 DB はテナントの一覧、session、システム管理の情報だけ。ユーザーと業務データはすべてテナント DB |
| ID | `uuid`。既定は `uuidv7()`。tenant ID と無記名の回答だけは、作成時刻が分からない `gen_random_uuid()` |
| 削除（C-1） | 利用者が削除した行は `deleted_at` を入れて残す。DB の権限でも `DELETE` を許さない。ファイルの実体は 30 日後に消す |
| 日時 | `timestamptz(3)`（UTC）。終日の予定も日本時間の 0:00 を入れ、検索の条件を 1 つにする |
| 繰り返し予定 | 登録時に 1 回ごとの行へ展開する。設備の予約と 1 対 1 に対応させるため |
| 対象者の指定 | 送る種類（回覧、アンケートなど）は送信時に人へ展開して固定する。見る範囲（お知らせ、フォルダ）は見るたびに現在の所属で判定する |

## 2. table の配置

```mermaid
flowchart LR
    subgraph C["共通 DB（control）"]
        C1["tenants"]
        C2["sessions"]
        C3["system_admins、system_admin_credentials<br/>system_admin_tokens、system_sessions"]
        C4["auth_throttles"]
        C5["control_audit_logs、job（pg-boss）"]
    end
    subgraph T["テナント DB（テナントごと）"]
        T1["tenant_info（tenant ID と schema の版の照合用、1 行）"]
        T2["users、user_credentials<br/>user_roles、user_tokens"]
        T3["組織、グループ"]
        T4["業務データ"]
        T5["files、notifications"]
        T6["audit_logs、job（pg-boss）"]
    end
    C1 -.->|"tenant ID"| T1
    C2 -.->|"user ID（外部キーなし）"| T2
```

### 2.1 共通 DB

```mermaid
erDiagram
    tenants ||--o{ sessions : "ログイン中"
    system_admins ||--o| system_admin_credentials : "パスワード"
    system_admins ||--o{ system_sessions : "ログイン中"
    system_admins ||--o| system_admin_tokens : "初回設定、再設定"
    tenants {
        uuid id PK "gen_random_uuid"
        text code UK "ログインに使う。変更不可"
        text name
        text status "provisioning / active / suspended"
        jsonb initial_admin "作成の完了時に消す"
    }
    sessions {
        bytea token_hash PK "SHA-256"
        uuid tenant_id FK
        uuid user_id "テナント DB の users"
        uuid session_stamp
        timestamptz last_seen_at
        timestamptz expires_at
    }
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
    system_sessions {
        bytea token_hash PK
        uuid system_admin_id FK
        uuid session_stamp
        timestamptz last_seen_at
        timestamptz expires_at
    }
    auth_throttles {
        bytea key_hash PK "対象の種類と値の SHA-256"
        int attempt_count
        timestamptz window_started_at "回数を数え始めた時刻"
        timestamptz blocked_until
    }
```

- テナントのユーザーとシステム管理者の session は、取り違えないように table を分ける。
- システム管理者のパスワードは別の table に置く。table の区分と理由は[システム管理](detail/tenant-admin.md) 3.1 による。
- `control_audit_logs` は、システム管理者と ops の操作を記録する（列はテナントの `audit_logs` と同じ形）。
- `sessions` と `auth_throttles` の区分は `ephemeral` で、期限切れの行は後のログインのときに消す（[認証](detail/auth.md)）。
- `initial_admin` は、最初のテナント管理者の氏名、ログイン ID、メールアドレスである。ops がテナント DB に登録したら `null` にし、共通 DB に個人情報を残さない。
- DB 名は `tenant_{tenant ID の hex 32 桁}`、アプリ用の user 名は `{DB 名}_app` とし、tenant ID だけから決める。

### 2.2 テナント DB: ユーザー、組織、共通部品

```mermaid
erDiagram
    users ||--o| user_credentials : "パスワード"
    users ||--o{ user_roles : "追加のロール"
    users ||--o{ user_tokens : "初回設定、再設定"
    users ||--o{ organization_members : "所属（兼務を含む）"
    organizations ||--o{ organization_members : ""
    users ||--o{ organization_managers : "上長"
    organizations ||--o{ organization_managers : ""
    organizations ||--o{ organizations : "上位の組織"
    users ||--o{ group_members : ""
    groups ||--o{ group_members : ""
    users ||--o{ notifications : "受信者"
    users ||--o{ notification_settings : "メールの要否"
    users ||--o{ files : "アップロードした人"
    users {
        uuid id PK
        text login_id UK "無効化後も再利用しない"
        text display_name
        text email "必須"
        text phone_number "任意"
        timestamptz disabled_at
    }
    user_credentials {
        uuid user_id PK
        text password_hash
        uuid session_stamp
    }
    user_tokens {
        uuid user_id PK
        text purpose PK "initial / reset"
        bytea token_hash UK "SHA-256"
        timestamptz expires_at
    }
    organizations {
        uuid id PK
        uuid parent_id FK
        text name
        int sort_order
    }
    organization_members {
        uuid organization_id PK
        uuid user_id PK
        boolean is_primary "主たる所属"
    }
    organization_managers {
        uuid organization_id PK
        uuid user_id PK
    }
    files {
        uuid id PK
        text purpose "どの機能のファイルか"
        text name
        text status "uploading / available / purging / purged"
        text version_id
        bigint size_bytes
        timestamptz attached_at
        timestamptz deleted_at
    }
```

- パスワードの hash と `session_stamp` は `user_credentials` に分け、ユーザーの一覧の問い合わせで誤って読まれないようにする。行がないユーザーは「招待中」とする。
- `users` は削除しない。退職者は無効にし、過去の投稿には氏名を表示し続ける。
- 組織の階層は `parent_id` で持ち、下位の展開は再帰の問い合わせで行う。階層を変える処理は、組織の全体に対する advisory lock を取って循環を防ぐ。
- 所属していない人も上長にできる。1 つの組織に複数の上長を置ける。

### 2.3 テナント DB: 業務データ

列は主なものだけを示す。すべての table に「3. 共通の規則」の列が付く。

```mermaid
erDiagram
    event_series ||--o{ events : "繰り返しを展開"
    events ||--o{ event_attendees : "参加者"
    events ||--o{ reservations : "同時予約"
    facilities ||--o{ reservations : ""
    polls ||--o{ poll_candidates : "候補日時"
    polls ||--o{ poll_participants : "対象者"
    poll_candidates ||--o{ poll_answers : ""
    poll_participants ||--o{ poll_answers : "出欠"
    polls |o--o| events : "確定した予定"
    events {
        uuid series_id FK "単発は null"
        uuid organizer_id FK
        text visibility "public / private"
        boolean is_all_day
        timestamptz starts_at
        timestamptz ends_at
    }
    reservations {
        uuid facility_id FK
        uuid event_id FK "予約だけなら null"
        uuid reserved_by FK
        timestamptz starts_at "除外制約"
        timestamptz ends_at "除外制約"
    }
    polls {
        text status "open / confirmed / cancelled"
        timestamptz closes_at
    }
```

```mermaid
erDiagram
    posts ||--o{ comments : ""
    announcements ||--o{ announcement_organizations : "対象。全社なら 0 行"
    message_threads ||--o{ messages : "返信"
    message_threads ||--o{ message_participants : "送信者と宛先、既読"
    circulars ||--o{ circular_recipients : "対象者、確認の日時"
    folders ||--o{ folders : "上位のフォルダ"
    folders ||--o{ folder_permissions : "ユーザーか組織、閲覧か編集"
    folders ||--o{ shared_files : ""
    folders {
        uuid parent_id FK "最上位は null"
        uuid permission_folder_id FK "権限の判定に使うフォルダ"
        uuid root_folder_id FK "最上位のフォルダ"
    }
    contacts {
        text scope "shared / personal"
        uuid created_by FK
    }
    announcements {
        text audience "all / organizations"
        timestamptz publish_from
        timestamptz publish_until
    }
```

```mermaid
erDiagram
    surveys ||--o{ survey_questions : ""
    survey_questions ||--o{ survey_options : "選択肢"
    surveys ||--o{ survey_targets : "対象者と、回答済みかどうか"
    surveys ||--o{ survey_responses : "回答"
    survey_responses ||--o{ survey_answers : "設問ごとの値"
    time_entries ||--o{ time_entry_histories : "打刻と修正の履歴"
    surveys {
        boolean is_anonymous
        text status "open / closed"
        timestamptz closes_at
    }
    survey_targets {
        uuid survey_id PK
        uuid user_id PK
        boolean has_answered "無記名では日時を持たない"
    }
    survey_responses {
        uuid id PK "無記名は gen_random_uuid"
        uuid respondent_id "無記名は null"
    }
    survey_answers {
        uuid id PK "無記名は gen_random_uuid"
    }
    time_entries {
        uuid user_id FK
        date work_date
        text kind "出勤 / 退勤 / 休憩開始 / 休憩終了"
        timestamptz occurred_at
    }
```

- 添付は、機能ごとの対応表（`post_attachments`、`message_attachments` など。`file_id` は一意）で業務データと結び付ける。どの機能にも属さない汎用の対応表は作らない。区分は `entity` とし、`deleted_at` を持たせる。編集で添付を外したときも行を残し、戻せるようにするためである。
- **フォルダの権限**は、どのフォルダにも個別に設定でき、設定がなければ親と同じになる。`permission_folder_id` には、自分か上位のうち、設定がある最も近いフォルダを入れる。付けられた権限はこの列で、最上位のフォルダの作成者かどうかは `root_folder_id` で判定する（規則は[認証・認可](auth-and-permissions.md) 6.5）。
- **アンケートの下書き**は server に保存しない。作成と公開を 1 つの操作にし、そのときに対象者を展開する。
- **繰り返し予定**は、登録時に 1 回ごとの `events` に展開する。終了日を必須とし、開始から 2 年以内、かつ 366 回以下に限る。空き時間検索、カレンダー、ポータル、設備の予約が、単発と同じ問い合わせで済む。「終了なし」の繰り返しは作れない。
- **設備の予約**は 1 回につき 1 行とし、削除した行を除いた除外制約で重複を防ぐ（4.1）。取り消しは削除として扱う。`event_id` は、予定との同時予約を作る T-26 の migration で追加する。
- **無記名のアンケート**では、回答者、回答日時、作成時刻を含む ID を `survey_responses` と `survey_answers` に持たせない。`survey_targets` にも回答日時を持たせない。`updated_at` も回答日時になるので付けず、ID はすべて `gen_random_uuid()` にする。これらの列がないことを schema のテストで確認する。詳しい方法と、DB を直接見た場合に残る推測の可能性は T-37 で評価する。閲覧の制限は[認証・認可](auth-and-permissions.md)の 6.2 による。

## 3. 共通の規則

### 3.1 命名と型

| 対象 | 規則 | 例 |
|---|---|---|
| table、列 | snake_case。table は複数形 | `circular_recipients` |
| 主キー | `id uuid`。対応表は 2 つの外部キーの複合主キー | |
| 外部キー | `{単数形}_id`。人の役割を表す場合は `{役割}_id` か `{動詞}_by` | `folder_id`、`organizer_id`、`created_by` |
| 日時、日付、真偽 | `_at`、`_date`、`is_` / `has_` | `closes_at`、`work_date` |
| 期間 | 開始を含み、終了を含まない。`starts_at` と `ends_at` に `CHECK (starts_at < ends_at)` | |
| 種類、状態 | `text` と `CHECK`。値は英小文字の snake_case。PostgreSQL の enum は使わない。**機能の追加で増える値**（`files.purpose`、通知の種類、監査ログの操作名）には `CHECK` を付けず、`packages/contract` の型で守る。複数のタスクが同じ制約を作り直して、互いの値を消すのを防ぐ | `status` |
| 制約、index | `{table}_{内容}_{種類}`。種類は `pk`、`uq`、`fk`、`ck`、`ex`、`ix`。1 列の主キーだけは、自動の `{table}_pkey` のままにする | `reservations_period_ex` |

- 外部キーは必ず付け、`ON DELETE` は指定しない（既定の拒否）。DB をまたぐ ID と、監査ログの操作した人と対象の ID は、外部キーなしで持つ。
- 制約名は API のエラーへの変換に使う（[API の規則](api-conventions.md) 4 章）ため、自動生成の名前に任せない。
- `timestamptz` は精度をミリ秒（`timestamptz(3)`）にする。既定のマイクロ秒のままだと、JavaScript の `Date` で値が切り捨てられ、paging で行が抜けるためである。
- 業務の値を `jsonb` に入れない。例外は、監査ログの詳細と `tenants.initial_admin` だけとする。

### 3.2 共通の列

`platform/db` に列の定義の部品を置き、すべての機能で使う。

| 列 | 付ける table | 内容 |
|---|---|---|
| `created_at` | すべて（下の例外を除く） | DB の `now()` |
| `created_by` | 利用者が作る table | 作成者。所有者の判定にも使う |
| `updated_at`、`version` | 更新する table | `version` は更新のたびに 1 増やし、同時更新の検出に使う |
| `deleted_at`、`deleted_by` | 利用者が削除できる table | 4 章 |

例外: `survey_targets`、`survey_responses`、`survey_answers` には、記名か無記名かを問わず、`created_at` も `updated_at` も付けない。記名の回答日時が必要なら、T-37 で別の列として設計する。

### 3.3 table の区分と DB の権限

すべての table に次の区分を付ける。区分がなければ、ops と CI を失敗させる（[基本設計書](basic-design.md) 4.5）。

| 区分 | テナント用 user の権限 | 対象 |
|---|---|---|
| `entity` | `SELECT`、`INSERT`、`UPDATE` | 自分の ID を持つ業務データ、ユーザー、ファイルの記録、添付の対応表、回覧やメッセージの宛先。**`DELETE` を許さないことで、C-1 を DB でも守る** |
| `relation` | 上に加えて `DELETE` | 所属、上長、グループのメンバー、ロール、フォルダの権限、予定の参加者などの対応表 |
| `ephemeral` | 上に加えて `DELETE` | session、token、試行の回数、通知の設定など、業務の記録ではないもの |
| `append_only` | `SELECT`、`INSERT` | 監査ログ、打刻の履歴、アンケートの回答 |
| `read_only` | `SELECT` | `tenant_info` |

pg-boss の schema（`pgboss`）には、library が必要とする権限だけを別に与える（[非同期処理とメール送信](detail/async-mail.md) 6 章）。共通 DB の table にも同じ区分を使う。

PostgreSQL 18.4 で、`DELETE` の権限がなくても外部キーの検査と論理削除が動くこと、`entity` の `DELETE` と `append_only` の `UPDATE` が拒否されることを確認した（2026-12-26、使い捨ての script）。

## 4. 削除と保存

### 4.1 削除の規則（C-1、NFR-14）

```mermaid
flowchart TD
    D["利用者が画面で削除"] --> Q{"何を消すか"}
    Q -->|"投稿、予定、フォルダなど<br/>（entity）"| E["deleted_at と deleted_by を入れる<br/>画面と API からは消える"]
    Q -->|"所属、参加者、権限の設定など<br/>（relation）"| R["行を消す<br/>権限に関わる変更は監査ログに残す"]
    Q -->|"勤怠、監査ログ"| X["削除の機能を作らない"]
    E --> F{"添付や共有ファイルがあるか"}
    F -->|"ある"| G["同じ transaction で files にも deleted_at を入れる"]
    G --> H["30 日後に worker が S3 の実体を消し、<br/>status を purged にする。行は残す"]
    F -->|"ない"| K["そのまま残す"]
```

- 読み取りでは、削除済みの行を必ず除く。条件は各機能の `visible{対象}(ctx)`（[認証・認可](auth-and-permissions.md) 6.4）に、**自分と親の両方の分**を含め、呼び出す側に書かせない。
- 一意制約と除外制約には `WHERE (deleted_at IS NULL)` を付け、削除した名前や時間帯を再び使えるようにする。`users.login_id` と `tenants.code` は例外で、再利用を許さない。
- 親を消すときは、**ID を指定して単独で取得できる子**（フォルダの中のフォルダとファイルなど）と添付にも、同じ transaction で同じ時刻（`ctx.now`）を入れる。先に消えていた子の時刻は変えない。対象はフォルダや投稿などの内容に限る。親を経由しないと読めない子（設問、宛先など）は変えない。
- 親が削除済みなら、子も「見つからない」として扱う。
- 組織は、下位の組織か所属者（無効なユーザーを含む）がいる間は削除できない（409）。削除するときは、上長の行も同じ transaction で消し、監査ログに残す。階層の問い合わせでも、削除済みの組織を除く。
- 設備を削除しても、予約の行は残す。新しい予約はできなくなる。「親が削除済みなら見つからない」の例外とし、既存の予約は設備名とともに表示し続け、取り消しもできる。
- ほかの人がまだ見られるデータの添付は消さない。メッセージで自分の受信箱から消す操作は、削除ではなく本人だけの非表示とする。
- 「変更」で上書きした前の値は残さない。勤怠だけは、修正の履歴を残す（ATT-5）。誤って二重に打刻した場合の取り消しは、削除ではなく修正の一種とし、行と履歴を残して集計から外す（T-39）。
- **削除の取り消しは、画面には用意しない**（要件にない）。30 日以内なら、運用者が ops で `deleted_at` の一致する行をまとめて戻す。手順は T-46 で用意する。予約の時間帯がすでに埋まっている場合は、制約により戻せない。

DB の行を物理的に消してよいのは、`relation` と `ephemeral` だけである。30 日の値はコードの 1 か所に置く。

### 4.2 ファイルの状態

```mermaid
stateDiagram-v2
    [*] --> uploading: 送信の開始
    uploading --> available: サイズなどを照合
    uploading --> purging: 取り消し、または 24 時間たっても完了しない
    available --> 削除待ち: 添付先の削除（deleted_at）
    available --> purging: 取り消し、または 24 時間たっても添付されない
    削除待ち --> available: 運用者が戻す（30 日以内）
    削除待ち --> purging: 30 日後
    purging --> purged: worker が実体を削除
    purged --> [*]
```

- 添付するときは `attachFiles(ctx, tx, { purpose, fileIds })` を呼ぶ。自分がアップロードし、`available` で、同じ `purpose` で、まだどこにも添付していないファイルだけを受け付ける。他人のファイルの ID を指定して内容を得ることを防ぐ。
- 実体を消す前に `purging` にし、その後の添付、完了、取得を拒否する。24 時間は送信の開始から数える。
- key の列は持たない。テナントと file ID から毎回作る。
- 送信と取得の route の分担は、[API の規則](api-conventions.md) 9 章による。部品の使い方は[ファイルの保存](detail/file-storage.md) 2 章による。

### 4.3 ファイルの制限（D-9）

| 項目 | 結論 |
|---|---|
| ファイル共有 | 1 ファイル 2 GB まで |
| 掲示板、お知らせ、メッセージ、回覧の添付 | 1 ファイル 100 MB まで、1 件につき 10 個まで |
| テナントの合計 | 2.5 TB まで（設定値）。想定の 2 TB を超えて増え続け、費用が膨らむのを止める。送信中の申告サイズと、削除待ちの分も含めて数える |
| 種類 | 誤って開くと実行されるもの（`exe`、`msi`、`scr`、`com`、`bat`、`cmd`、`ps1`、`vbs`、`hta`、`lnk`）を拡張子で拒否する。ほかは制限しない。圧縮ファイルの中は調べない |
| 添付しないまま始められる送信 | 1 人 24 時間で 100 件、合計 20 GB まで。取り消した分も数える。開始と取り消しの繰り返しで、容量と費用を使わせない |
| ウイルス検査 | **行わない** |

ウイルス検査をしない理由は次のとおり。

- 要件になく、アップロードできるのはログインした社内のユーザーだけである。
- AWS の標準的な方法（GuardDuty の S3 向け検査）は 1 GB あたり 0.1185 USD で、4 TB の保存に約 485 USD、以後も追加のたびにかかる（［1］）。ClamAV を自分で動かす場合も、常時のメモリーと定義の更新が必要になる。
- ファイルはアプリと別の origin から、必ずダウンロードとして渡すため、アプリの権限では動かない。利用者の PC 側の対策は、各 PC のウイルス対策に頼る。

必要になったら、`uploading` と `available` の間に「検査中」を足せる。

### 4.4 停止したテナント（D-10）

**停止しても、DB と S3 のデータはそのまま残す。** 別の保存先に移したり、期限で消したりしない。

| 対象 | 停止中の動き |
|---|---|
| ログイン、既存の session | すぐに使えなくなる。request ごとに `tenants.status` を確認する |
| worker | job を取り出さない。30 日後のファイルの削除も止まり、再開した後に続きから行う |
| migration | 停止中も適用する。再開したときに古い schema のままにならないようにする |
| バックアップ | 対象に含め続ける |
| 再開 | 状態を `active` に戻すだけでよい |

DB の保存料は 1 GB あたり月 0.138 USD で、ファイルは自動で安い層に移る。そのため、2 テナントの規模では移す手間に見合わない。退会したテナントが増えて容量が問題になったら見直す。

## 5. 対象者の指定

組織とグループを使う機能は、次の 2 つのどちらかに従う。混ぜると、異動したときの見え方が機能ごとに変わるためである。

| 方式 | 使う機能 | 動き |
|---|---|---|
| 送信時に固定 | メッセージ、回覧、アンケート、予定の参加者、日程調整 | 組織やグループで選んでも、送信時に有効なユーザーへ展開し、1 人 1 行で保存する。後で異動した人にも残り、後から入った人には届かない。送った後に宛先を足す機能は作らない（予定の参加者だけは、作成者が変えられる） |
| 見るたびに判定 | お知らせ、フォルダの権限、組織の上長による勤怠の閲覧 | 組織の ID を保存し、現在の所属で判定する。異動はすぐに反映される |

- **組織を指定したら、必ず下位の組織も含む。** 含まない指定は用意しない。
- 兼務者は、どれか 1 つの所属が当てはまれば対象になる。
- 展開と判定は、機能 `directory` が公開する次の関数だけを使う。各機能で再帰の問い合わせを書かない。

| 関数 | 返すもの |
|---|---|
| `resolveAudience(ctx, tx, { userIds, organizationIds, groupIds })` | **有効なユーザーだけ**の ID（重複なし）。存在しない ID があれば 400 |
| `listOrganizationIdsOf(ctx, db, userId)` | 所属する組織と、その上位の組織の ID |
| `listManagedUserIds(ctx, db)` | 自分が上長として勤怠を見られるユーザーの ID。下位の組織と、無効なユーザーも含む |
| `isManagerOf(ctx, db, userId)` | 1 人についての判定 |

- 読み取りの関数の `db` には `ctx.db` か `tx` を渡す。transaction の中では必ず `tx` を渡す（`ctx.db` は error になる）。
- 一般ユーザーが人を探す API（`GET /api/directory/users`）と、対象者を選ぶ画面の部品も `directory` が持つ。`/api/users` は、`user-admin` が持つ管理用の API とする。
- `users` は `platform` の table なので、氏名での検索や並び替えのために、各機能が join してよい。使ってよい列は `platform/auth` が公開するものに限り、`user_credentials` は join しない。
- お知らせの通知は、掲載開始の時点で対象になる人へ送る。

## 6. 根拠

確認日は 2026-12-26。

| No. | 内容 | URL |
|---|---|---|
| 1 | GuardDuty の S3 向けマルウェア検査の東京 region の料金 | https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonGuardDuty/current/ap-northeast-1/index.csv |
