# 監査ログ、アプリケーションログ、エラー処理

- 対象: T-09（Issue #25）。`platform/audit`、`platform/log`、`platform/http`、`packages/contract/src/audit/`
- 機能を作るタスクは、**2 章だけ**を読めばよい

## 1. 結論

| 論点 | 結論 |
|---|---|
| 記録の忘れ | API の定義（`defineRoute`）に `audit` を必ず書く。書いたのに記録しない API は 500 になり、テストで見つかる |
| 秘密の値の混入 | 記録できる操作と項目を一覧で決める。一覧にない項目は型と実行時の両方で拒否する |
| 業務の変更との整合 | 同じ transaction で書く。片方が失敗すれば、両方が残らない |
| 変更と削除 | アプリ用の DB user には `SELECT` と `INSERT` だけを与える |
| アプリケーションログ | `ctx.log` だけを使う。request ID と tenant ID は自動で付く |
| エラーの応答 | code と request ID だけを返す。想定外の例外の内容は、応答にもログにも値を出さない |

```mermaid
flowchart LR
    R["defineRoute<br/>audit の宣言"] --> S["service"]
    subgraph TX["1 つの transaction"]
        S --> B[("業務の table")]
        S --> A["recordAudit"] --> L[("audit_logs")]
    end
    A -.->|"記録した操作名"| V{"宣言と一致?"}
    V -->|"一致"| OK["2xx"]
    V -->|"違う"| NG["500"]
    S & V --> LOG["アプリケーションログ<br/>（標準出力の JSON）"]
```

## 2. 機能を追加する手順

例はロールの変更（`user.role_changed`）。記録する操作は[認証・認可](../auth-and-permissions.md) 7 章で決めている。

### 2.1 操作と項目を一覧に足す

`packages/contract/src/audit/{機能}.ts` に書き、`audit/index.ts` の一覧に 1 行足す。共通 DB に残す操作は `controlAuditActions`、ほかは `tenantAuditActions` に入れる。部品は `common/audit.ts` にある。

```ts
// packages/contract/src/audit/user.ts
export const userActions = defineAuditActions({
  'user.role_changed': {
    label: 'ロールの変更', // 閲覧の画面に出す名前
    target: 'user', // 対象の種類。targetId に ID を渡す
    fields: { roles: auditField.change(auditField.listOf(roles)) }, // 変更の前後
  },
});
```

| 部品 | 使う値 |
|---|---|
| `id`、`ids`、`flag`、`count` | ID、真偽、件数 |
| `instant`、`date`、`month` | 日時、日付、年月 |
| `oneOf`、`listOf` | 決まった値。状態、理由、ロールなど |
| `name` | 人、組織、設備の名前、ログイン ID、メールアドレス |
| `change(…)` | 変更の前後（`{ before, after }`。値がなければ `null`） |
| `optional(…)` | 変えなかった項目を省く場合 |

- `z.string()` などを直接書くと型の error になる。自由な文章を入れる部品はない。
- `password`、`token`、`title` のような名前の `name` は、起動時に error になる。ID や件数には使える（`revokedSessions: auditField.count()`）。
- `name` に本文、件名、パスワードを渡すことは、型では防げない。レビューで確かめる。非公開の予定は、件名を入れずに ID だけを残す。

### 2.2 API に宣言し、transaction の中で記録する

```ts
// routes.ts
export const updateRolesRoute = defineRoute({
  method: 'put',
  path: '/api/users/:userId/roles',
  access: { permission: 'user.manage' },
  audit: ['user.role_changed'],
  // …
});

// service.ts
await ctx.db.transaction(async (tx) => {
  const before = await replaceRoles(ctx, tx, userId, input.roles);
  await recordAudit(ctx, tx, {
    action: 'user.role_changed',
    targetId: userId,
    detail: { roles: { before, after: input.roles } },
  });
});
```

| `audit` の値 | 意味 |
|---|---|
| `'none'` | 記録しない |
| `['user.role_changed']` | 成功したら、どれか 1 つ以上を必ず記録する |
| `{ when: '他人の投稿を消した場合', actions: ['post.deleted'] }` | 条件によって記録する |

- GET では省ける（`'none'` と同じ）。勤怠の CSV 出力のような持ち出しには書く。
- 記録したかの確認は commit の後なので、500 になっても業務の変更は残る。開発中に見つけるための仕組みである。
- 取り消された transaction の記録は数えない。値が同じで何も変えないことがある API は、`when` の形にする。
- `await` を忘れない（lint が error にする）。
- 操作した人は `ctx` から決まる。`user` を持たない context（worker の job、ログインの前）では `actor: 'system'`、`'ops'`、`'anonymous'` のどれかを書く。両方から呼ばれる処理は、`if ('user' in ctx)` で分けて、それぞれで `recordAudit` を呼ぶ。
- 共通 DB では `recordControlAudit(ctx, tx, …)` を使う。

### 2.3 業務の処理が失敗しても残す記録

ログインの失敗のように、処理が失敗しても残すものは、**業務の transaction の外で、単独の transaction にして記録してから** error を投げる。

```ts
await ctx.db.transaction((tx) =>
  recordAudit(ctx, tx, {
    actor: 'anonymous',
    action: 'auth.login_failed',
    targetId: user?.id ?? null, // 該当者がいるときだけ。入力された値は残さない
    detail: { reason: 'invalid_credentials' },
  }),
);
throw new AppError('invalid_credentials');
```

- 業務の transaction の中で記録して error を投げると、記録も消える。
- 宣言との照合は成功した場合だけなので、失敗時の記録は機能ごとのテストで確かめる。
- 記録に失敗したら、その error をそのまま投げる。記録のないまま処理を続けない。
- 存在しないテナントのコードでの失敗は、残す DB がないので、アプリケーションログだけに残す（入力された値は出さない）。

### 2.4 ログとエラー

```ts
ctx.log.info('import_finished', { count }); // 出来事の名前（英小文字の snake_case）と、短い値
ctx.log.error('mail_failed', error, { attempt }); // error の message は出ない

throw new AppError('not_found');
throw new AppError('rate_limited', { retryAfterSeconds: 60 });

// 一意制約や除外制約の違反を code に変える。対応表にない違反は 500
await convertViolation({ reservations_period_ex: 'facility_already_reserved' }, () =>
  tx.insert(reservations).values(row),
);
```

- `console` と `process.stdout`、`process.stderr` は使えない（lint）。
- パスワード、token、本文、メールアドレスをログに渡さない。名前や形から分かるものは自動で伏せるが、すべては防げない。
- user ID を、無記名のアンケートの処理でログに出さない。自動では付けていない。request ID でもほかの記録と結び付くため、回答の処理では、本人を示す値をどのログにも書かない。

## 3. 監査ログの table

テナント DB の `audit_logs` と共通 DB の `control_audit_logs` は同じ列を持つ。

| 列 | 内容 |
|---|---|
| `id` | UUIDv7 |
| `occurred_at` | 操作の時刻（`ctx.now`）。一覧は `(occurred_at, id)` で並べる |
| `created_at` | 記録の時刻（DB の時計） |
| `actor_type`、`actor_id` | `user`（共通 DB では `system_admin`）、`system`、`ops`、`anonymous`。ID は人の場合だけ |
| `action` | 操作名 |
| `target_type`、`target_id` | 対象 |
| `detail` | 一覧で決めた項目だけの JSON |
| `request_id` | エラーの応答、アプリケーションログと同じ ID |
| `ip_address` | 接続元。取り方が決まるまでは `null`（T-10、T-44） |

- `actor_id` と `target_id` に外部キーを付けない。対象の table は操作ごとに違い、記録を参照先の都合で失敗させないためである。
- 操作名の値は `CHECK` で限らず、形だけを確かめる（[データモデル](../data-model.md) 3.1）。
- 使わなくなった操作も、一覧から消さない。過去の記録を表示できなくなる。

## 4. アプリケーションログ

標準出力に 1 行の JSON で出す。値の中の改行は escape されるので、偽の行は作れない。

| 項目 | 内容 |
|---|---|
| `time`、`level`、`service`、`event` | 常に出す |
| `requestId`、`tenantId` | `ctx.log` が付ける。呼び出す側では変えられない |
| `error` | 種類、PostgreSQL などの code、制約と table の名前、file と行番号。**message は出さない**（入力の値と SQL が入るため） |

- request ごとに `request_completed` か、5xx なら `request_failed` を 1 行出す。path は定義の形（`/api/posts/:postId`）で、実際の ID と query は出さない。`/api/health` の成功は出さない。
- 想定外の例外で process が止まる場合も、同じ形で出して終了 code 1 で終わる。
- テナントの利用者がログを検索する機能は作らない。

## 5. エラーの応答

| 投げられたもの | 応答 | ログ |
|---|---|---|
| `AppError` | その code | `request_completed`（5xx は `request_failed`） |
| 使えないテナント | 401 か 503（[テナントの分離](tenant-isolation.md) 3 章） | 理由 |
| そのほか（DB の error、接続の失敗、誤りなど） | 500 `internal_error` | `error` の項目 |

- 利用者が伝えた request ID で、アプリケーションログと監査ログを探せる。
- `AppError` の code は英小文字の snake_case だけを受け付ける。`new AppError(error.message)` のような書き方で内容が漏れるのを防ぐ。

## 6. 残る危険

- アプリ用の DB user は記録を追加できるので、API の process が乗っ取られると、偽の記録は作られる。既存の記録は変えられない。
- 共通 DB の操作した人（`systemAdmin`）は、テナントの `user` と違い、差し替えを実行時に見つけられない。T-10 で同じ照合を足す。
- ops 用の user は table の所有者なので、変更も削除もできる。運用者を信頼する前提で、バックアップと照合して気づく。

## 7. 後のタスクへの引き継ぎ

| タスク | 内容 |
|---|---|
| T-10 | 認証の処理（`authenticateUser`）の中で監査ログを記録しない（呼ばれた API の `audit` の宣言と合わず 500 になる）。context を request をまたいで使い回さない（500 になる）。`withUser` と同じ、システム管理者の差し替えの照合を足す。接続元は、信頼する proxy の段数だけ右から選ぶ。`auth` の残りの操作（ログアウト、制限の開始など）を一覧に足す。`readIpAddress` で接続元を決める。存在しないテナントのコードでの失敗をログに出す |
| T-14 | job ごとに `createPublicContext` から context を作る（log に付いた tenant ID は後から変わらない）。元の request の ID は job の data に入れ、`originRequestId` としてログに出す。`entry/worker.ts` で log を渡す |
| T-12 | ロールの名前は `contract/src/audit/user.ts` に仮で置いた。ロールの定義に合わせて 1 か所にする |
| T-16 | テナントの操作と、ops の操作（`provision`、`migrate` など）を共通 DB に記録する。ops は `pg` の接続を直接使うので、`openControlDb` で別に記録するか、経路を足すかを決める。`bootstrap` は table を作る前なので対象にできない |
| T-17 | 一覧の API と画面。操作の名前は `label` を使う。項目の表示名の対応表を足す。絞り込みに必要な index を足す |
| CSV を返すタスク | 応答を stream で返すと、途中の error を Hono の server が `console` に出し、値が漏れうる。stream の error は自分で捕まえて `ctx.log` に出す |
| T-45 | `level` が `error` の行と、`request_failed` を通知の条件に使える |
