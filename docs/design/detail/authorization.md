# 認可（ロールと権限）

- 対象: T-12（Issue #34）。`packages/contract/src/common/permission.ts`、`apps/server/src/platform/auth`、`platform/http`、`apps/web/src/shared/auth`
- 方式の理由は[認証・認可](../auth-and-permissions.md) 5〜6 章による
- 機能を作るタスクは、**2 章だけ**を読めばよい

## 1. 結論

| 論点 | 結論 |
|---|---|
| 規則の場所 | 権限名とロールの対応は `common/permission.ts` の 1 つの表だけ。画面、API、監査ログが同じ表を使う |
| 判断する場所 | `defineRoute` の `access` を `platform/http` が調べる。処理は権限を持つ人だけが実行する |
| 指定漏れ | 型の error、起動時の error、テストの 3 段階で見つける。実行時に判断できない場合は拒否する |
| 反映の時期 | request ごとに DB からロールを読む。変更は、ログイン中の人にも次の request から効く |
| 最後の管理者 | 自分のロールは変えられず、変更は 1 件ずつ順に行う。有効なテナント管理者が必ず 1 人は残る |
| 画面 | メニューとボタンの出し分けだけ。隠しても、可否は API が決める |

```mermaid
flowchart TD
    R["request"] --> A{"access の値"}
    A -->|"public"| H["処理"]
    A -->|"system_admin"| S{"システム管理者の session"}
    S -->|"ある"| H
    S -->|"ない"| E401["401"]
    A -->|"signed_in、permission"| U{"テナントの session"}
    U -->|"ない"| E401
    U -->|"ある"| D["同じ問い合わせで<br/>user_roles を読む"]
    D --> P{"表で、ロールが<br/>権限を持つか"}
    P -->|"signed_in"| H
    P -->|"持つ"| H
    P -->|"持たない"| E403["403"]
    H --> V["policy.ts<br/>行ごとの判定（404、403）"]
```

## 2. 機能から使う方法

### 2.1 API

```ts
export const publishRoute = defineRoute({
  method: 'post',
  path: '/api/announcements',
  access: { permission: 'announcement.publish' },
  // …
});
```

- 使う権限名は 3 章の表にある。新しい権限が必要なら、[認証・認可](../auth-and-permissions.md) 5.2、3 章の表、`common/permission.ts` の表、テストの期待値の 4 つを同じ PR で直す。
- API を足したら、`entry/routes.test.ts` の一覧にも権限名を 1 行書く。`signed_in` と `public` には理由も書く。書かないか、`access` と違うとテストが失敗する。
- 権限があっても、すべての行を使えるわけではない。行ごとの判定は、機能の `policy.ts` に書く（[認証・認可](../auth-and-permissions.md) 6.4）。
- `policy.ts` で「管理者も可」を判定するときは、ロール名ではなく権限名で `ctx.user.permissions.has('user.manage')` のように調べる。ロールは context に入れていない。
- 未ログインの 401 と、権限のないロールの 403 は、共通のテストがすべての API について自動で調べる（7 章）。機能ごとに書かなくてよい。

### 2.2 画面

```tsx
// メニュー(features/{機能}/index.ts)。permission は省けない。全員に出すものは null
menu: [{ section: 'admin', label: 'ユーザー', to: '/admin/users', permission: 'user.manage' }],

// ボタン
const can = useCan();
return <>{can('announcement.publish') && <Button>掲載する</Button>}</>;

// 画面全体
<RequirePermission permission="user.manage"><UserListPage /></RequirePermission>
```

- どれも `/api/me` の権限を使う表示の補助である。**API の `access` の代わりにはならない。**
- 権限が変わっても、`/api/me` を読み直す（画面に戻る、再読み込みする）までは前の表示が残る。その間の操作は API が 403 を返す。

### 2.3 ユーザーを無効にする処理（T-17）

ロールの変更と同じ `lockUserChange` を、transaction の最初に呼ぶ。別の lock や独自の判定を使うと、「管理者 A を無効にする」と「管理者 B のロールを外す」が同時に進み、管理者がいなくなる。

```ts
await ctx.db.transaction(async (tx) => {
  const target = await lockUserChange(ctx, tx, userId); // 401、403、404 はここで投げる
  // target の version を確かめ、変更し、監査ログを記録する
});
```

- 自分自身を対象にすると 403 になる。自分にもできる変更（管理者が自分の氏名を直すなど）には使わない。
- 無効化では、`user_credentials` の `session_stamp` も変える。ロールは消さない。

## 3. 権限表

| 権限 | 一般 | お知らせ担当 | テナント管理者 |
|---|---|---|---|
| `schedule.use`、`facility.use`、`poll.use` | ○ | ○ | ○ |
| `bbs.use`、`announcement.use`、`message.use`、`circular.use` | ○ | ○ | ○ |
| `file.use`、`contact.use`、`survey.use` | ○ | ○ | ○ |
| `attendance.use`、`directory.use` | ○ | ○ | ○ |
| `announcement.publish` | - | ○ | ○ |
| `facility.manage` | - | - | ○ |
| `user.manage`、`organization.manage` | - | - | ○ |
| `audit.read` | - | - | ○ |

- 複数のロールを持つ人の権限は合計になる。
- **システム管理者は、どの権限も持たない。** 認証も context の型も別で、`/api/system/` の下だけを使える。逆に、テナントの利用者は、ロールに関係なく `/api/system/` を使えない。
- 組織の上長とフォルダの権限は、ロールではなくデータとの関係で決める（T-18、T-34）。

## 4. データ

```mermaid
erDiagram
    users ||--o{ user_roles : "追加のロール"
    user_roles {
        uuid user_id PK, FK
        text role PK "announcer、tenant_admin"
        timestamptz created_at
    }
```

- 一般ユーザーは全員なので、行を作らない。行がなければ、一般ユーザーの権限だけになる。
- `CHECK` で 2 つの値に限る。表にない値を読んだ場合も、権限を与えない。
- 区分は `relation` とし、外したロールの行は消す。履歴は監査ログに残る。
- table は `platform/auth/schema/roles.ts` に置き、機能からは参照できない。

## 5. ロールの変更

`PUT /api/users/{userId}/roles`（`user.manage`）。画面は T-17 で作る。

| | 内容 |
|---|---|
| 入力 | `{ "roles": ["announcer"], "version": 3 }`。追加のロールの全体を送り、置き換える。空の配列なら一般ユーザーに戻る |
| 応答 | `{ "roles": ["announcer"], "version": 4 }`。`version` は `users` の値で、T-17 のユーザーの変更と共通 |
| 400 | `member`、`system_admin` などの付けられない値、未知の項目 |
| 401 | 待つ間に、操作する人が無効になった |
| 403 | 権限がない（待つ間に失った場合を含む）、対象が自分 |
| 404 | いないユーザー、別のテナントのユーザー |
| 409 | `version` が古い |

```mermaid
sequenceDiagram
    participant A as 管理者 A
    participant API as API
    participant T as テナント DB
    participant B as 管理者 B
    A->>API: B のロールを外す
    B->>API: A のロールを外す（同時）
    API->>T: A の処理が advisory lock を取る
    API->>T: B の処理は、lock を待つ
    API->>T: A が今も有効な管理者かを読み直す
    API->>T: B のロールを消し、version を増やし、監査ログを残す
    API-->>A: 200
    Note over API,T: commit で lock が外れる
    API->>T: B を読み直すと、管理者ではない
    API-->>B: 403（A は管理者のまま）
```

- 操作する人は、lock を取った後に有効な管理者であることを確かめられ、自分は対象にできない。このため、変更の後も少なくとも操作した人が管理者として残る。
- 自分かどうかは、path の文字列ではなく、DB から読んだ ID で調べる。UUID は大文字でも同じ人を指すためである。
- lock はテナントの DB ごとに分かれ、ほかのテナントを待たせない。
- 無効にした人と招待中の人のロールも変えられる。再び有効にする前に、管理者の権限を外せるようにするためである。
- `user.role_changed` に、対象者、変更の前後、操作した人を、変更と同じ transaction で残す。内容が同じなら、何も変えず、記録もしない。
- session は切らない。次の request から新しい権限になるので、切る必要がない。変更の瞬間に処理中の request は、認証したときの権限で終わる。

## 6. 指定漏れを見つける仕組み

| 誤り | 見つかる時期 |
|---|---|
| `access` を書かない、権限名を間違える | 型チェック |
| 型を避けて、`access` を省く、空にする、未知の値にする | 起動時（`defineRoute` の検査） |
| `defineRoute` を使わずに `/api` を足す | lint、起動時 |
| 権限名を選び間違える、権限名が必要な API を `signed_in` や `public` にする | `entry/routes.test.ts`（手で書いた一覧と一致しない）。一覧も同じ誤りなら見つからないので、レビューで 3 章の表と照合する |
| 表の内容を変える | 表の期待値を手で書いたテスト（単体と DB） |
| メニューの `permission` を書かない | 型チェック |

## 7. テスト

| 確かめること | 場所 |
|---|---|
| 17 の権限 × ロールの 4 通りの組み合わせの、許可と拒否 | `common/permission.test.ts`、`test/db/authorization.test.ts`（本物の session と DB） |
| すべての API の、未ログインの 401 と、権限のないロールの 403 | `test/db/authorization.test.ts`、`signed_in` の API の 401 は `test/db/auth.test.ts` |
| 付与と取り消しが、既存の session の次の request から効く | 同じ |
| 2 人の管理者が互いのロールを同時に外しても、1 人が残る | 同じ。lock を待つ状態を作ってから、同時に進める |
| 別のテナントのユーザーのロールを変えられない | 同じ、`test/isolation/auth.ts` |

結合テスト（T-48 以降）の観点: ロールごとのメニュー、権限のない画面の URL を直接開いた場合、ログイン中の人のロールを変えた後の操作。

## 8. 残る危険

| 内容 | 扱い |
|---|---|
| テナント管理者は、ほかの人を管理者にできる | 要件どおり。監査ログで分かる |
| 管理者が 1 人だけで、その人がログインできなくなると、画面からは直せない | 運用者が ops で、設定用のメールを送る（T-16） |
| 運用者は DB を直接変更できる | アプリでは防げない。AWS の権限と記録で管理する（T-43、T-45） |

## 9. 後のタスクへの引き継ぎ

| タスク | 内容 |
|---|---|
| T-16 | 最初のテナント管理者には、ops が `users` と同じ transaction で `user_roles` に `tenant_admin` を入れる（`platform/ops/seed.ts` が例）。最初の 1 人には操作する人がいないので、API は使えない。付与は監査ログに残す（経路は[監査ログ](audit-log.md) 7 章で決める）。`seed` は local 専用で記録しないので、この点は例にしない。`/api/system/` の API は、`access: 'system_admin'` にする |
| T-17 | ロールの割り当て画面は 5 章の API を使う。一覧か詳細の API で、今のロールと `version` を返す。無効化は 2.3 による。再有効化も同じ関数を使う。**「無効化とロールの変更」「無効化どうし」を同時に行っても管理者が残るテストを必ず書く**（lock を待たせる部品は `test/support/user-change-lock.ts`）。`lockUserChange` を呼び忘れても、lint では見つからないためである |
| T-20 など | 5.2 の権限名を使う。通知とポータルは `signed_in` とし、理由の一覧に足す |
