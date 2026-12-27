# 基本設計: API と処理の規則

- 作成日: 2026-12-26
- 位置づけ: [基本設計書](basic-design.md)の後半（3/4）。`defineRoute` と context の形は基本設計書 9 章、認可の書き方は[認証・認可](auth-and-permissions.md) 6.4 による

## 1. 早見表

| 項目 | 規則 |
|---|---|
| URL | `/api/{複数形の kebab-case}`。システム管理だけ `/api/system/` |
| JSON | 項目は camelCase。値がない場合は `null` を返し、項目を省かない |
| 日時、日付 | `2026-12-26T01:00:00.000Z`、`2026-12-26` |
| 一覧 | `{ "items": [], "nextCursor": null }` |
| エラー | `{ "error": { "code", "requestId", "fields" } }` |
| 見られないデータ | 404 |
| 同時更新 | `version` を送り、違えば 409 |
| 本文 | plain text だけ。HTML も Markdown も受け付けない |

## 2. URL と method

| 操作 | method と path | 成功時 |
|---|---|---|
| 一覧、検索 | `GET /api/posts?limit=50&cursor=…` | 200 |
| 詳細 | `GET /api/posts/{postId}` | 200 |
| 作成 | `POST /api/posts` | 201 と作成した内容 |
| 一部の変更 | `PATCH /api/posts/{postId}` | 200 と変更後の内容 |
| 対応表をまとめて置き換え | `PUT /api/users/{userId}/roles` | 200 |
| 削除 | `DELETE /api/posts/{postId}` | 204。削除済みなら 404 |
| 状態を変える操作 | `POST /api/circulars/{circularId}/confirm` | 200 |

- 親がないと意味を持たない子だけを、親の下に置く（`/api/posts/{postId}/comments`）。入れ子は 1 段までとする。
- 自分のデータは `/api/me/` に置く（`/api/me/profile`、`/api/me/notifications`）。自分の user ID を送らせない。下の path ごとに、持つ機能を 1 つに決める。`/api/me`（ユーザーと権限）と `/api/me/password` は `platform/auth`、`/api/me/profile` は `user-admin`、`/api/me/managed-organizations`（自分が上長である組織）は `directory`、`/api/me/notifications` と `/api/me/notification-settings` は `notification`。
- 本人以外の勤怠のように対象者を選ぶ場合は、`GET /api/attendance?userId=…&month=…` のように指定する。省いた場合は本人とする。
- `GET` でデータを変更しない。既読にする操作も `POST` にする。監査ログの記録だけは例外とする。
- 本文のある request は、`Content-Type: application/json` だけを受け付ける。
- 1 つの path の処理は 1 つの機能だけが持つ。tenant ID は URL、body、header のどこにも置かない。例外はシステム管理の API（`/api/system/`）だけで、操作の対象として path にテナントの ID を置く（`/api/system/tenants/{tenantId}/suspend`）。
- PATCH は、送られた項目だけを変える。`null` は「値を消す」を意味する。

## 3. 入力の検証

`packages/contract/common` の部品を使い、機能ごとに書き直さない。

| 種類 | 規則 |
|---|---|
| object | 未知の項目を拒否する（`z.strictObject`） |
| 文字列 | 前後の空白を除き、NFC にそろえる。制御文字を拒否する。長さを必ず制限する。正規化の前にも、余裕を持たせた長さの上限（`.max(n, { abort: true })`）を置き、`defineRoute` が確かめる。独自の検査や変換も、この上限の後に置く。目安は、名前 100、件名 200、本文 10,000 文字 |
| パスワード | 前後の空白を除かない。長さは[認証・認可](auth-and-permissions.md) 3.2 |
| 配列 | 件数の上限を必ず付け、重複を除く。対象者は 1,000 件まで。query の項目は、配列の要素を含めて 100 個まで |
| 期間 | 開始 < 終了。検索できる長さに上限を付ける（カレンダーは 62 日） |
| 検索語 | 100 文字まで。部分一致とし、`%`、`_`、`\` を escape する共通の関数を使う。大文字と小文字は区別しない |
| URL | `http` と `https` だけ。解析の前に長さの上限を置く |
| body の大きさ | 1 MB まで。ログインなどの公開 API と、ログイン中のパスワードの変更は 16 KB まで。ファイルは S3 に直接送る |

本文の中の URL は、画面が `http` と `https` だけを link にする（`rel="noopener noreferrer"`）。

## 4. エラー

```json
{
  "error": {
    "code": "invalid_request",
    "requestId": "0193f2c4-7d1e-7a55-9c1b-3f0f8f6f2a10",
    "fields": [{ "path": "title", "code": "too_long" }]
  }
}
```

- `fields` は `invalid_request` のときだけ付ける。入力された値は返さない。
- API は日本語の文を返さない。画面が、`packages/contract` にある code と日本語の対応表から表示する。共通の code は `common/error.ts`、`fields` の code は `common/field-error.ts` にあり、server も `toFieldErrorCode` で同じ code を付ける。
- 画面には `requestId` も表示し、利用者からの問い合わせをログと結び付けられるようにする。

| HTTP | code | 使う場面 | 画面の動き |
|---|---|---|---|
| 400 | `invalid_request` | 形式や範囲の誤り | 項目の下に表示 |
| 401 | `unauthenticated` | 未ログイン、期限切れ、停止、無効 | ログイン画面へ |
| 401 | `invalid_credentials` | ログインの失敗（理由は返さない） | form に表示 |
| 403 | `forbidden` | 権限がない。見えているが操作できない | 表示だけ |
| 403 | `origin_mismatch` | `Origin` が違う、またはない | 再読み込みを案内 |
| 404 | `not_found` | 存在しない、見る権限がない、削除済み、別のテナント | 「見つかりません」。4 つを区別しない |
| 409 | `version_conflict` | ほかの人が先に変更した | 最新の内容の読み込みを案内 |
| 409 | `invalid_state` | 今の状態ではできない（締め切り後の回答など） | 最新の状態を表示 |
| 409 | 機能ごとの code | 一意制約や除外制約の違反（`facility_already_reserved` など） | form の先頭に表示 |
| 413 | `payload_too_large` | body やファイルが大きすぎる、容量の上限 | 上限を表示 |
| 429 | `rate_limited` | 回数の制限。`Retry-After` を付ける | 待つ時間を表示 |
| 500 | `internal_error` | 想定外 | 共通の画面 |
| 503 | `unavailable` | メンテナンス、schema が古い、混雑 | 共通の画面 |

- 処理では `AppError(code)` を投げ、HTTP の応答には共通の処理だけが変換する。想定外の例外の内容は応答に含めない。
- 機能ごとの code は `packages/contract/{機能}` に、日本語の文と一緒に定義する。
- DB の制約の違反は、制約名から code への対応表で変換する。先に検索して確かめるだけでは、同時の操作で漏れるためである。対応表にない違反は 500 にする。共通の関数 `convertViolation` を使う（[監査ログ](detail/audit-log.md) 2.4）。

## 5. 日時

**保存と通信は UTC、表示と「日」の区切りは日本時間とする。**

| 種類 | DB | API | 例 |
|---|---|---|---|
| 瞬間 | `timestamptz(3)` | ISO 8601、UTC、ミリ秒つき | `2026-12-26T01:00:00.000Z` |
| 日付 | `date` | `YYYY-MM-DD`（日本時間の日付） | `2026-12-26` |
| 年月 | `date`（1 日） | `YYYY-MM` | `2026-12` |

- 終日の予定は、DB では `starts_at` に初日の日本時間 0:00、`ends_at` に最終日の翌日 0:00 を入れ、`is_all_day` を付ける。API では日付だけの `startDate` と `endDate`（最終日を含む）を使う。変換は予定の機能の 1 か所で行う。
- 期間は、開始を含み終了を含まない。10:00〜11:00 と 11:00〜12:00 は重ならない。
- 処理の中の現在時刻は `ctx.now` を使う。1 つの request や job の間は変わらず、テストでは固定できる。`new Date()`、`Date.now()`、SQL の `now()` を直接使わない（`created_at` の既定値は除く）。lint で守る。
- 画面が送る時刻を、打刻や回答の時刻に使わない。server が決める。例外は、本人が打刻を修正するときに入力する時刻だけで、修正した時刻は server が履歴に残す。
- 日本時間への変換は `packages/contract/common/datetime` の関数だけを使い、ブラウザーや server の timezone の設定に頼らない。DB の接続の timezone は UTC に固定し、SQL で日付にするときは `AT TIME ZONE 'Asia/Tokyo'` を明示する。
- 日本には夏時間がないため、1 日は常に 24 時間として扱ってよい。

## 6. 一覧

| 種類 | 方法 | 例 |
|---|---|---|
| 増え続けるもの | cursor。`limit` は既定 50、最大 100 | 投稿、メッセージ、通知、監査ログ |
| 期間で区切るもの | `from` と `to` を必須にし、全件を返す | 予定、設備の予約、勤怠 |
| 数が限られるもの | 全件を返す。1,000 件を超えたらエラーにせず、cursor に変える | 組織、設備、グループ |

- 並びは必ず一意に決める。最後の条件に `id` を加え、`(created_at, id) < (…)` のように比べる。
- cursor は、並びに使う値と `id` を base64url にしたものとする。画面は中身を解釈しない。server は形式を検証し、認可の条件は毎回付け直す。
- 総件数は返さない。数える負荷と、権限のない行の存在が分かることを避けるためである。未読の件数のように必要なものは、認可の条件を付けた専用の API にし、99 を超えたら「99+」と表示する。
- 並びと絞り込みに使える項目は、schema の一覧から選ばせる。列名を受け取らない。
- 人の表示は、すべて共通の `UserSummary`（`id`、`displayName`、`isDisabled`）を使う。一覧ではまとめて取得し、行ごとに問い合わせない。

## 7. 更新と同時実行

- 複数の人や画面から変更できるデータの PATCH と、状態を変える操作には、読んだときの `version` を含める。`UPDATE … WHERE id = … AND version = …` が 0 行なら 409 にする。
- 対応表をまとめて置き換える PUT（ロール、所属、上長、フォルダの権限など）には、親の `version` を含め、親の `version` を増やす。後から保存した人が、前の変更を黙って消すのを防ぐ。
- `status` は、人の操作だけで変える。期限や掲載期間の判定は、job で `status` を変えず、常に `ctx.now` と `closes_at` などを比べる。判定の関数を `policy.ts` に 1 つ置き、一覧、件数、受付で同じものを使う。job が遅れても、期限後の回答を受け付けないようにするためである。
- 状態を変える操作（確定、締め切り、確認）は、`UPDATE` の条件に今の状態を含め、2 回実行されても結果が 1 つになるようにする。自分の確認や既読のように、繰り返しても結果が同じものは、2 回目も成功とする。
- 二重の登録は、可能なものは一意制約で防ぐ（1 人 1 回の回答など）。画面は送信中にボタンを無効にし、変更する request を自動で再試行しない。
- 複数の行を変える処理は、1 つの transaction にまとめる。その中で S3 やメールなどの外部の通信をせず、job に任せる。
- 監査ログ、通知、job の登録は、業務の変更と同じ transaction で行う。

## 8. HTTP の共通設定

`platform/http` で全 route に付ける。

| 項目 | 値 |
|---|---|
| `Cache-Control` | API は `no-store` |
| `Content-Security-Policy` | `default-src 'self'` を基本に、S3 への接続だけを足す。`script-src` に `unsafe-inline` を許さない。`frame-ancestors 'none'`、`object-src 'none'`、`base-uri 'none'`、`form-action 'self'` |
| その他 | `Strict-Transport-Security: max-age=15552000; includeSubDomains`（180 日）、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY`。ほかは Hono の `secureHeaders` の既定による |
| `Origin` | GET と HEAD 以外は、設定値の `APP_ORIGIN` と完全に一致しなければ拒否する。ない場合も拒否する |
| CORS | 許可しない |
| request ID | server が作る。クライアントの値は使わない |

- `style-src` は `'self' 'unsafe-inline'` とする。Mantine が `<style>` で変数を入れるためで、ブラウザーで確認した（[画面の共通部品](detail/ui-common.md) 8 章）。
- メールなどに載せる URL は `APP_ORIGIN` から作り、request の `Host` を使わない。
- CSV は UTF-8（BOM つき）、改行は CRLF とする。`=`、`+`、`-`、`@`、tab、改行で始まる値には `'` を付け、Excel で数式にならないようにする。ただし、server が計算した数値には付けない。作成は `platform/http` の共通の関数を使う。

## 9. ファイル、通知、job の使い方

[基本設計書](basic-design.md) 5.2 と 6.2 のうち、機能タスクが守ることをまとめる。

**ファイル**（書き方は[ファイルの保存](detail/file-storage.md) 2 章）

| 操作 | route | 認可 |
|---|---|---|
| 送信の開始 | 機能ごと（`POST /api/posts/uploads`） | その機能の書き込みの権限。上限サイズも機能ごと |
| 分割送信の URL、完了の通知、取り消し | `platform/storage` の共通（`/api/uploads/{fileId}`、`…/parts`、`…/complete`） | 送信を始めた本人だけ |
| 取得 | 機能ごと（`GET /api/posts/{postId}/attachments/{fileId}`）。署名付き URL を JSON で返す | 添付先を見られる人（`visible{対象}`）。ファイルがその添付先のもので、削除されていないことも確認する |

- ファイルの ID だけで取得できる共通の API は作らない。
- 署名付き URL の期限は、取得が 5 分、送信が 15 分とし、共通部品に固定する。取得は必ずダウンロードとして渡す。
- bucket の CORS は、origin を `APP_ORIGIN` だけ、method を必要なものだけに限る。

**通知**

- `notify(ctx, tx, …)` には、受信者が見てよい内容だけを渡す。通知は発生した時点の写しで、後から業務データを読み直さない。
- 見られる期間が決まっているもの（お知らせ）は、`visibleUntil` を渡す。
- 元のデータの削除、受信者を対象から外す変更、掲載の取りやめ、掲載期間の変更では、同じ transaction で `retractNotifications(ctx, tx, { targetType, targetId, recipientIds? })` を呼ぶ。掲載期間を変えた場合は、新しい期間で通知し直す。取り消した通知は一覧にも件数にも出さず、メールは送信の直前に確認して止める。
- 通知の種類は NTF-3 の 5 つに限る。日程調整の回答の依頼は「予定への招待」に含める。
- 移動先は、`targetType`（`event`、`poll`、`announcement` など）と `targetId` で表す。画面とメールの path は、`packages/contract` にある `targetType` ごとの対応表から作り、URL を通知に保存しない。

**job**

- 業務の変更と同じ transaction で登録し、ID だけを渡す。実行するときに最新の状態を読み直す。
- 2 回実行されても結果が変わらないように作る。

## 10. コードの置き場所

| 内容 | 置き場所 |
|---|---|
| 入出力の schema、エラーの code と文、権限名、通知の種類 | `packages/contract/src/{機能}.ts`。共通の部品は `common/` |
| 入口 | `features/{機能}/routes.ts` |
| 業務の処理、transaction | `features/{機能}/service.ts` |
| 認可の条件 | `features/{機能}/policy.ts` |
| DB の問い合わせ | `features/{機能}/repository.ts` |
| table | `features/{機能}/schema.ts` |
| job | `features/{機能}/jobs.ts` |
| ほかの機能に公開する関数 | `features/{機能}/index.ts` |

file が大きくなったら、同じ役割の名前を付けた directory に分ける（`service/create.ts` など）。機能の名前は[画面と機能の一覧](screens-and-features.md) 5 章のとおりとする。

## 11. 必須のテスト

機能タスクは、API ごとに次を確認する。最初の 2 つは、共通のテストがすべての API を自動で調べる（[認可](detail/authorization.md) 7 章）。

| 確認すること | 期待する結果 |
|---|---|
| ログインしていない | 401 |
| 権限のないロール | 403 |
| 添付先を見られない人が添付の取得を要求。別の投稿の ID と組み合わせた場合も | 404 |
| 親を削除した後に、子の ID を直接指定 | 404 |
| 同じテナントの、見る権限がない人が ID を指定 | 404。一覧、検索、件数にも出ない |
| 見えるが操作できない人 | 403 |
| 別のテナントの ID を、path、query、body のそれぞれで指定 | 404 か 400。データが変わらない |
| 削除した後の詳細、一覧、検索、添付 | 404 か、含まれない |
| 未知の項目（`role`、`createdBy` など）の送信 | 400 |
| 古い `version` での更新 | 409 |
| 無効にしたユーザー、停止したテナントの session | 401 |

応答に余分な項目が含まれないことは、`defineRoute` の応答の schema で守り、共通部品のテストで確認する。
