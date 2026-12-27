# 基本設計: 画面と機能の一覧

- 作成日: 2026-12-26
- 位置づけ: [基本設計書](basic-design.md)の後半（4/4）。画面の細部は、各機能の詳細設計書で決める

## 1. 画面の遷移

```mermaid
flowchart TD
    L["ログイン<br/>/login"] --> P["ポータル<br/>/"]
    L --> R["再設定の申請<br/>/password/forgot"]
    M(["メールのリンク"]) --> S["パスワードの設定<br/>/password/set"] --> L
    R -.-> M
    P --> G1["予定・設備"]
    P --> G2["コミュニケーション"]
    P --> G3["情報共有"]
    P --> G4["勤怠"]
    P --> G5["管理<br/>（テナント管理者だけ）"]
    P --> ME["自分の設定<br/>/me"]
    N(["通知（画面内、メール）"]) --> D["対象の詳細画面"]
    SM(["メールのリンク"]) --> SP["システム管理者のパスワードの設定<br/>/system/password/set"] --> SL
    SL["システム管理者のログイン<br/>/system/login"] --> ST["テナント管理<br/>/system/tenants"]
```

- 各画面は URL を持ち、直接開ける。未ログインならログイン画面に移り、ログイン後に元の画面へ戻る。
- 戻り先は URL に入れず、router の state で渡す。同じ origin の path だけを受け付ける。`new URL(値, 自分の origin)` で解釈し、origin が一致しなければポータルに移る。システム管理の画面とテナントの画面の間では移動しない。システム管理の画面で戻り先がない場合は、テナント管理に移る。
- 通知のメールの URL には、テナントコードを含めない。招待と再設定のリンクは、[認証・認可](auth-and-permissions.md) 3.3 の形でコードを含める。

## 2. 画面の一覧

| 分類 | 画面 | path | 使える人 | タスク |
|---|---|---|---|---|
| 認証 | ログイン | `/login`、`/login/:tenantCode` | 全員（未ログイン） | T-10 |
| 認証 | 再設定の申請、パスワードの設定 | `/password/forgot`、`/password/set` | 全員（未ログイン） | T-13 |
| - | ポータル | `/` | 一般 | T-41 |
| 予定・設備 | カレンダー（日・週・月、グループ） | `/schedule` | 一般 | T-22、T-24 |
| 予定・設備 | 予定の詳細、登録、変更 | `/schedule/events/:id`、`…/new`、`…/:id/edit` | 一般 | T-22、T-23、T-26 |
| 予定・設備 | 設備の予約状況、予約 | `/facilities` | 一般 | T-25 |
| 予定・設備 | 空き時間検索 | `/availability` | 一般 | T-27 |
| 予定・設備 | 日程調整の一覧、詳細、登録 | `/polls`、`/polls/:id`、`/polls/new` | 一般 | T-28 |
| コミュニケーション | 掲示板の一覧、詳細、投稿 | `/bbs`、`/bbs/:id`、`/bbs/new` | 一般 | T-29 |
| コミュニケーション | お知らせの一覧、詳細 | `/announcements`、`/announcements/:id` | 一般 | T-30 |
| コミュニケーション | お知らせの掲載、変更 | `/announcements/new`、`…/:id/edit` | お知らせ担当 | T-30 |
| コミュニケーション | メッセージの一覧、詳細、作成 | `/messages`、`/messages/:id`、`/messages/new` | 一般 | T-31 |
| コミュニケーション | 回覧の一覧、詳細、作成 | `/circulars`、`/circulars/:id`、`/circulars/new` | 一般 | T-32 |
| 情報共有 | ファイル共有 | `/files`、`/files/folders/:id` | 一般 | T-33、T-34 |
| 情報共有 | アドレス帳（社内、社外） | `/contacts/users`、`/contacts/external` | 一般 | T-35、T-36 |
| 情報共有 | アンケートの一覧、回答、作成、結果 | `/surveys`、`/surveys/:id`、`/surveys/new`、`…/:id/results` | 一般 | T-37、T-38 |
| 勤怠 | 打刻、月次の勤怠 | `/attendance` | 一般 | T-39、T-40 |
| 勤怠 | 部下の勤怠、CSV 出力 | `/attendance/members` | 上長、テナント管理者 | T-40 |
| 自分 | 連絡先、パスワード、通知の設定 | `/me` | 一般 | T-13、T-17、T-21 |
| 自分 | 通知の一覧 | `/notifications` | 一般 | T-20 |
| 自分 | グループの一覧、作成、変更 | `/groups` | 一般 | T-19 |
| 管理 | ユーザー | `/admin/users` | テナント管理者 | T-17 |
| 管理 | 組織、所属、上長 | `/admin/organizations` | テナント管理者 | T-18 |
| 管理 | 会議室・設備 | `/admin/facilities` | テナント管理者 | T-25 |
| 管理 | 監査ログ | `/admin/audit-logs` | テナント管理者 | T-17 |
| システム管理 | パスワードの設定（未ログイン） | `/system/password/set` | リンクを持つ人 | T-16 |
| システム管理 | ログイン、テナント、監査ログ | `/system/login`、`/system/tenants`、`/system/audit-logs` | システム管理者 | T-16 |

`/admin/` は画面の分類で、API は機能ごとの URL（`/api/users` など）のままとする。

## 3. 共通レイアウト

```mermaid
flowchart TB
    subgraph PC["PC（幅 768px 以上）"]
        direction TB
        H1["ヘッダー: テナント名、通知、自分のメニュー"]
        subgraph B1[" "]
            direction LR
            N1["メニュー<br/>（常に表示）"] --- C1["画面の内容<br/>見出し、操作、本文"]
        end
        H1 --- B1
    end
    subgraph SP["スマートフォン（幅 768px 未満）"]
        direction TB
        H2["ヘッダー: メニューのボタン、通知、自分のメニュー"]
        C2["画面の内容<br/>（1 列）"]
        N2["メニュー<br/>（ボタンで開く）"]
        H2 --- C2
        H2 -.-> N2
    end
```

- メニューは、上の表の分類ごとにまとめ、使えない項目を表示しない。各機能が route とメニューの定義を 1 つずつ持つ。
- 表示の制御は利便のためであり、可否は必ず API が判定する。画面は `GET /api/me` の権限を使う。上長かどうかは `GET /api/me/managed-organizations` で調べる。
- 確認する幅は 375px と 1280px とする。横スクロールは、週の表示や月次の表のように避けられない場合だけ、その部品の中で許す。
- スマートフォンでは、表を 1 件ずつのカードに変える。hover だけで使える操作を作らない。押す範囲は 44px 以上とする。
- システム管理の画面は、色と見出しを変え、テナントの画面と見分けられるようにする。

## 4. 画面の規則

| 場面 | 規則 |
|---|---|
| 読み込み中 | 枠を先に出す（skeleton）。ボタンは送信中の表示にする |
| 0 件 | 何もない理由と、次の操作を示す |
| エラー | 部分の失敗はその場所に、画面全体の失敗は共通の画面に出す。再試行のボタンと `requestId` を付ける |
| 成功 | 短い通知を出し、詳細か一覧に移る |
| 削除、取り消せない操作 | 確認の dialog を出し、何が消えるかを書く |
| 入力の途中で離れる | 変更があれば確認する |
| 日時 | `2026/12/26(土) 10:00`、期間は `10:00〜11:00`。24 時間表記、週の始まりは日曜 |
| 人 | 氏名。無効なら「（無効）」を付ける。同姓同名を区別できるように、選ぶ画面では所属も表示する |
| 対象者を選ぶ | `features/directory` が公開する共通の部品を使う（組織、グループ、ユーザー）。組織を選ぶと下位の組織も含むことと、人数を表示する |
| 言語 | 日本語だけ。文言は各機能の file に置く。多言語の仕組みは入れない |
| 操作と読み上げ | keyboard で操作でき、入力欄に label を付ける。色だけで状態を表さない |

- データの取得は TanStack Query を使う。key は `[機能, 種類, 条件]` とし、変更の後は同じ機能の key を無効にして読み直す。予定と設備の予約のように連動するものは、相手の機能の key も無効にする。
- ログイン、ログアウト、401 のときは cache をすべて消し、前の利用者のデータを表示しない。cache を `localStorage` などに保存しない。
- form は Mantine の form と、`packages/contract` の schema を使い、同じ規則を画面と API で検証する。
- 利用者の入力を HTML として描画しない。`dangerouslySetInnerHTML` を lint で禁止する。

## 5. 機能と詳細設計書の対応

「directory」は `apps/server/src/features/`、`apps/web/src/features/`、`packages/contract/src/` で共通の名前とする。

| 機能 | directory | 主な table | 詳細設計書（`detail/`） | タスク |
|---|---|---|---|---|
| tenant 分離、DB | （`platform`） | `tenants`、`tenant_info` | `tenant-isolation.md` | T-08 |
| 監査ログ | （`platform`） | `audit_logs` | `audit-log.md` | T-09 |
| 画面の共通部品 | （`shared`） | - | `ui-common.md` | T-11 |
| 認証 | （`platform`）、画面は `auth` | `users`、`user_credentials`、`user_tokens`、`sessions` | `auth.md` | T-10、T-13 |
| 認可 | （`platform`） | `user_roles` | `authorization.md` | T-12 |
| 非同期処理、メール | （`platform`） | pg-boss | `async-mail.md` | T-14 |
| ファイルの保存 | （`platform`） | `files` | `file-storage.md` | T-15 |
| テナント管理 | （`control`）、画面は `system` | `tenants`、`system_admins` | `tenant-admin.md` | T-16 |
| ユーザー管理、監査ログの画面 | `user-admin` | `users`（`platform` の関数を使う） | `user-admin.md` | T-17 |
| 組織 | `directory` | `organizations`、`organization_members`、`organization_managers` | `organization.md` | T-18 |
| グループ | `directory` | `groups`、`group_members` | `group.md` | T-19 |
| 通知 | `notification` | `notifications`、`notification_settings` | `notification.md` | T-20、T-21 |
| 予定 | `schedule` | `events`、`event_series`、`event_attendees` | `schedule.md` | T-22〜T-24、T-26 |
| 設備 | `facility` | `facilities`、`reservations` | `facility.md` | T-25、T-26 |
| 空き時間検索、日程調整 | `poll` | `polls`、`poll_candidates`、`poll_participants`、`poll_answers` | `schedule-adjustment.md` | T-27、T-28 |
| 掲示板 | `bbs` | `posts`、`comments` | `bulletin-board.md` | T-29 |
| お知らせ | `announcement` | `announcements`、`announcement_organizations` | `bulletin-board.md` | T-30 |
| メッセージ | `message` | `message_threads`、`messages`、`message_participants` | `message.md` | T-31 |
| 回覧 | `circular` | `circulars`、`circular_recipients` | `circular.md` | T-32 |
| ファイル共有 | `file` | `folders`、`folder_permissions`、`shared_files` | `file-sharing.md` | T-33、T-34 |
| アドレス帳 | `contact` | `contacts` | `address-book.md` | T-35、T-36 |
| アンケート | `survey` | `surveys` と `survey_` で始まる table | `survey.md` | T-37、T-38 |
| 勤怠 | `attendance` | `time_entries`、`time_entry_histories` | `attendance.md` | T-39、T-40 |
| ポータル | `portal` | -（各機能の公開関数を使う） | `portal.md` | T-41 |

- 組織とグループを 1 つの `directory` にするのは、対象者の展開（`resolveAudience`）が両方を使い、分けると参照が循環するためである。file は分け、T-18 と T-19 を並行して進められるようにする。
- 詳細設計書には、画面、API、table、権限、状態遷移、通知、テストの観点を書く。この 4 つの文書に書いた共通の規則は繰り返さず、異なる点だけを理由とともに書く。
