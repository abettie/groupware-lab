# 認証（ログイン、ログアウト、session）

- 対象: T-10（Issue #29）。`platform/auth`、`platform/http`、`packages/contract/src/auth.ts`、`apps/web/src/features/auth`
- 方式の理由は[認証・認可](../auth-and-permissions.md) 2〜3 章による。パスワードの再設定は T-13 で加える
- 機能を作るタスクは、**2 章だけ**を読めばよい

## 1. 結論

| 論点 | 結論 |
|---|---|
| テナントの確定 | パスワードが一致した DB の tenant ID を session に書き、以後はそれだけを使う |
| session | 256 bit の乱数を `__Host-session` に入れ、共通 DB には SHA-256 の値だけを置く。最長 7 日、操作なしで 24 時間 |
| 無効化 | request ごとに、テナントの状態、ユーザーの無効化、`session_stamp` を DB で確かめる |
| パスワード | Argon2id（19 MiB、2 回、並列 1）。計算は process ごとに同時に 2 つ、待ちは 20 まで |
| 総当たり | ログイン ID ごとに 5 回の失敗で 1〜15 分。接続元ごとに 15 分で 100 回 |
| 接続元 | `X-Forwarded-For` の右から `TRUSTED_PROXY_HOPS` 番目。AWS は 2 |
| CSRF | GET と HEAD 以外は、`Origin` が `APP_ORIGIN` と完全に一致しなければ、認証の前に 403 |

## 2. 機能から使う方法

- API の `access` に `signed_in` か権限を書くと、ログイン済みの `UserContext` が渡る。session や cookie を機能で扱わない。
- ログイン中の人は `ctx.user.id`、テナントは `ctx.tenant`（`id`、`code`、`name`）で分かる。
- 権限はまだ誰にも与えていない。`access: { permission: … }` の API は、T-12 まで 403 になる。
- 外部キーで参照してよいのは `platform/auth/schema.ts` の `users` だけである。パスワードの table は、機能から参照できない場所に置いた。
- 分離テストの `setup` に渡る `ctx.user` は、DB に存在する人である。`created_by` にそのまま使える。
- 画面で API が 401 を返すと、`toApiError` を通ったときに、自動でログイン画面へ移る。機能の画面で 401 を分岐しない。

## 3. ログイン

```mermaid
sequenceDiagram
    participant B as ブラウザー
    participant A as platform/auth
    participant C as 共通 DB
    participant T as テナント DB
    B->>A: POST /api/auth/login
    A->>A: Origin、本文の大きさ、形式を確認
    A->>A: hash の計算の枠を予約（満杯なら 503。回数は数えない）
    A->>C: 接続元と、コードと ID の組の回数を加算
    alt 制限中
        A-->>B: 429（Retry-After）。hash は計算しない
    end
    A->>C: コードから active のテナントを検索
    A->>T: ユーザー、hash、session_stamp を読む
    A->>A: hash を必ず 1 回検証（該当者がいなければ見せかけの hash）
    alt 失敗
        A->>T: 監査ログ（失敗。制限が始まれば、それも）
        A-->>B: 401 invalid_credentials（理由によらず同じ）
    else 成功
        A->>T: 監査ログ（成功）
        A->>C: 古い session を消し、新しい session を作る。回数を戻す
        A-->>B: 204 と cookie
    end
```

- 存在しないテナントでの失敗は、記録する DB がないので、アプリケーションログに `login_unknown_tenant` だけを出す。入力された値は出さない。
- 失敗の理由（`invalid_credentials`、`user_disabled`）は、監査ログだけに残す。
- 制限中の試行は監査ログに残さず、制限の開始（`auth.login_blocked`）だけを残す。hash を計算しない安い request で、記録を大量に増やされるのを防ぐためである。

## 4. session

```mermaid
stateDiagram-v2
    [*] --> 有効: ログイン（毎回新しい token）
    有効 --> 有効: 操作（5 分に 1 回まで last_seen_at を更新）
    有効 --> 削除: ログアウト、同じブラウザーでの再ログイン
    有効 --> 期限切れ: 操作なし 24 時間、または最長 7 日
    有効 --> 無効: ユーザーの無効化、パスワードの変更
    有効 --> 利用不可: テナントの停止
    利用不可 --> 有効: テナントの再開（期限内だけ）
    期限切れ --> 削除: 後のログインのときに掃除
    無効 --> 期限切れ
```

- 停止の間も行は残るので、再開すると期限内の session は使える。残したくない場合は、T-16 の停止の処理で `sessions` の行を消す。
- cookie は `__Host-session; Secure; HttpOnly; SameSite=Lax; Path=/`。環境による分岐はない。`http://127.0.0.1` は、Chromium と Firefox が安全な接続元として扱い、`Secure` の cookie を保存する。Safari は保存しないため、local の開発には使えない。
- ログアウトは、監査ログ、session の削除、cookie の削除の順に行う。

## 5. 回数の制限

| 対象 | 数え方 | 制限 |
|---|---|---|
| コードと ID の組 | 検証の前に加算し、成功で消す。24 時間で数え直す | 5 回目から、失敗のたびに 1、2、4、8、15 分（以後 15 分） |
| 接続元 | 検証の前に加算し、成功で 1 だけ戻す。15 分ごとに数え直す | 100 回を超えたら 15 分 |

- 制限中の試行では、回数も期限も増やさない。待てば必ず 1 回は試せる。
- IPv6 は /64 でまとめる。利用者 1 人に /64 が割り当てられ、address を変えて制限を避けられるためである。
- 接続元の上限は、設計時の 50 から 100 に変えた。最長 7 日と、操作なし 24 時間の期限から、週の初めに全員のログインが重なる。200 人が同じ IP から入り、2 割が 1 回ずつ間違えると 40 回になり、50 では余裕がない。100 でも、1 つの接続元から試せるのは 1 日約 9,600 回で、15 文字以上のパスワードには十分小さい。
- 値は `platform/auth/limits.ts` にまとめた。
- key は値の SHA-256 で保存し、入力された ID を共通 DB に残さない。

### hash の計算の上限

0.25 vCPU、512 MB に制限したコンテナで測った（2026-12-27、x86_64。AWS の ARM では未確認）。

| 同時実行 | 1 秒あたりの検証 | `/health` 相当の応答の 95% 値 | メモリーの増加 |
|---|---|---|---|
| 1 | 約 6 回 | 約 55 ms | 約 20〜50 MB |
| 2（採用） | 約 8 回 | 約 50〜150 ms | 約 40〜70 MB |
| 4 | 約 7 回 | 約 100 ms | 約 70 MB |

- 枠は、試行を受け付けてから検証が終わるまで使う。監査ログと session の書き込みの間は持たない。
- 2 を超えても速くならない。待ちの上限 20 は、約 2.5 秒の待ち時間に当たる。超えたら 503 と `Retry-After: 5` を返す。
- prod の API は 2 task なので、1 秒に約 16 人がログインできる。

## 6. 接続元の IP address

```mermaid
flowchart LR
    B["ブラウザー<br/>203.0.113.5"] -->|"偽の値も送れる"| CF["CloudFront<br/>末尾に 203.0.113.5 を足す"]
    CF --> ALB["ALB<br/>末尾に CloudFront の IP を足す"]
    ALB --> API["API<br/>右から 2 番目を使う"]
```

| 構成 | `TRUSTED_PROXY_HOPS` | 使う値 |
|---|---|---|
| AWS（CloudFront → ALB → API） | 2 | 右から 2 番目 |
| Floci の ALB（`npm run local -- app`） | 1 | 右端 |
| 直接（普段の開発） | 0（既定） | 接続の相手の address |

- 利用者が付けた値は左に残るだけで、右から数えるため影響しない。数が足りなければ `null` とし、左端の値で補わない。
- `AWS_TARGET=aws` では、`TRUSTED_PROXY_HOPS` と `APP_ORIGIN`（https）がなければ起動しない。
- この方法は、API に届く経路が ALB だけであることを前提にする。security group で守る（T-44）。

## 7. 接続と本文の上限

| 項目 | 値 |
|---|---|
| 本文 | 公開 API は 16 KiB、ほかは 1 MiB |
| header の受信、request 全体の受信 | 20 秒、30 秒 |
| 同時の接続 | 1 process に 1,000 |

## 8. 画面

- 未ログインで開くとログイン画面に移り、ログイン後に元の画面へ戻る。戻り先は URL に入れず、router の state で渡す。外から作った link で移動先を決められないようにするためである。そのうえで、同じ origin の path だけに限る。
- 401 とログアウトでは、cache と表示中の通知をすべて消す。未保存の確認は出さない。
- 別の tab で違う人がログインしたときは、`/api/me` の読み直しで気づき、cache を消して画面を作り直す。

## 9. 開発用のログイン情報

`npm run local -- exec -- npm run ops -- seed` が、テナント `alpha` と `beta` に `admin` と `member` を作り、乱数のパスワードを画面に 1 回だけ表示する。固定のパスワードはどこにも置かない。もう一度実行すると、新しいパスワードに変わる。`AWS_TARGET=local` 以外では実行できない。

## 10. 残る危険

| 内容 | 扱い |
|---|---|
| 他人が失敗を重ねると、本人が最大 15 分ログインできない。待ち時間が明けるたびに繰り返せば続けられる | 使用中の session は切れない。監査ログの `auth.login_blocked` で気づける。続くようなら、以前に成功した端末を別に数える方法を検討する |
| 多数の接続元から同時に送ると、hash の枠が埋まり、ログインが 503 になる | ログイン済みの利用者には影響しにくい。続く場合は WAF を検討する（T-44） |
| テナントコードの有無は、応答の時間から分かる可能性がある | 秘密の値ではないため許容する |
| 端末を操作できる人は、session を使える | 期限とログアウトで抑える |

## 11. 後のタスクへの引き継ぎ

| タスク | 内容 |
|---|---|
| T-12 | `platform/auth` の認証で、`user_roles` を同じ問い合わせで読み、`permissions` を決める。今は空 |
| T-13 | `hashPassword` を使い、`password_hash` と `session_stamp` を同じ UPDATE で変える。計算は同じ hash の枠を通す。新しいパスワードの規則（15〜128 文字、よく使われる値の拒否）を加える。変更での現在のパスワードの失敗は、ログインと同じ回数に数える |
| T-14 | 期限切れの session と回数の行は、ログインの成功のときに 100 件ずつ消している。定期の job に移してもよい |
| T-16 | `authenticateSystem` と `withSystemAdmin` を使う。cookie は `HostCookies` に別の名前で足す |
| T-44 | API の task に `APP_ORIGIN`、`TRUSTED_PROXY_HOPS=2`、`DB_CONTROL_POOL_MAX`、`DB_TENANT_POOL_MAX`（[基本設計書](../basic-design.md) 4.4）を渡す。CloudFront と ALB は、`X-Forwarded-For` に追記する既定の設定のままにする |
| T-52 | 実際の CloudFront と ALB で、記録される IP が利用者のものになることと、偽の `X-Forwarded-For` が効かないことを確認する。ARM での hash の速さを測る |
