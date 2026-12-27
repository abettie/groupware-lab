# テナントの分離（DB の接続、migration、分離テスト）

- 対象: T-08。方式の理由は[基本設計書](../basic-design.md) 4 章、table の区分は[データモデル](../data-model.md) 3.3 による
- 機能を作るタスクは、**2 章だけ**を読めばよい

## 1. 結論

| 論点 | 結論 |
|---|---|
| 接続先の決定 | 認証済みの tenant ID だけから決める。`TenantConnections.open` だけが `TenantContext` を作れる |
| 取り違えの防止 | テナントごとの DB、user、pool に加えて、新しい接続ごとに DB の中の tenant ID を照合する |
| 権限 | table の定義に区分を必ず書き、ops が区分どおりに与える。書き忘れると migration が失敗する |
| 分離テスト | API ごとに正しい request を 1 つ書くと、ID を別テナントの値に置き換えた攻撃を自動で試す。書き忘れは失敗する |
| `tx` の入れ子 | 禁止。transaction の中で `ctx.db` を使った場合も error にする |

## 2. 機能を追加する手順

例は掲示板（`bbs`）。

### 2.1 table と migration

`apps/server/src/features/bbs/schema.ts` に定義する。区分は `tenantTable` の method 名で選ぶ。

```ts
import { check, text } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { createdAt, deletedAt, idColumn, tenantTable, updatedAt, version } from '../../platform/db/index.ts';

export const posts = tenantTable.entity(
  'posts',
  {
    id: idColumn(),
    title: text('title').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
    deletedAt: deletedAt(),
  },
  (table) => [check('posts_title_ck', sql`char_length(${table.title}) BETWEEN 1 AND 200`)],
);
```

| 区分 | 使える操作 | 例 |
|---|---|---|
| `entity` | 参照、追加、変更（削除は `deleted_at`） | 投稿、予定 |
| `relation`、`ephemeral` | 上に加えて削除 | グループのメンバー、通知の設定 |
| `appendOnly` | 参照、追加 | 監査ログ |
| `readOnly` | 参照 | `tenant_info` |

```bash
npm run db:generate:tenant -w @groupware-lab/server -- --name add_posts            # schema.ts の差分から SQL を作る
npm run db:generate:tenant -w @groupware-lab/server -- --custom --name posts_index # SQL を手で書く場合
npm run local -- exec -- npm run ops -- migrate                                    # local の全テナントに適用する
```

- 権限（`GRANT`）を migration に書かない。
- 適用済みの file を書き換えない。branch が古くなったら、`master` に rebase し、自分の migration を消して作り直す。`--custom` の SQL は消える前に退避し、作り直した file に戻す。
- 外部キーの参照先が別の機能や `platform` の table でも、`schema.ts` から相手の `schema.ts` を直接 import してよい。
- 1 つ前の version のアプリでも動く変更に分ける。列の削除と名前の変更は、使わなくなった後の別の release で行う。
- 共通 DB の table は `control-schema.ts` に `controlTable` で定義し、`db:generate:control` を使う。

### 2.2 API

`features/bbs/routes.ts` に定義し、一覧を `entry/routes.ts` に 1 行足す。

```ts
export const getPostRoute = defineRoute({
  method: 'get',
  path: '/api/posts/:postId',
  access: { permission: 'bbs.use' },
  request: { params: z.strictObject({ postId: z.uuid() }) },
  response: PostOutput,
  handler: (ctx, { params }) => getPost(ctx, params.postId),
});
export const bbsRoutes = [getPostRoute] as const;
```

```ts
// entry/routes.ts
export const apiRoutes = [...bbsRoutes] as const satisfies readonly AnyRoute[];
```

- request の object は、入れ子も含めて `z.strictObject` にする。文字列と配列には `.max()` を付け、ID は `z.uuid()` にする。日時は `precision` を指定し、`z.templateLiteral` は使わない。応答に `z.any()`、`z.unknown()`、`z.looseObject` を使わない。違反すると起動か分離テストが失敗する。
- 処理は `throw new AppError('not_found')` のように error を投げる。
- GET 以外の API には `audit` を必ず書く。監査ログとログの書き方は[監査ログ](audit-log.md) 2 章による。
- DB は `ctx.db` か、引数で受け取った `tx` だけを使う。まとめて変更するときは `ctx.db.transaction(async (tx) => …)`。その中で `ctx.db` を使うと error になる。
- ほかの機能から呼ばれる読み取りの関数は `(ctx, db: TenantDb | TenantTx, …)`、書き込みの関数は `(ctx, tx: TenantTx, …)` を受け取る。
- `execute` に渡せるのは sql`…` だけ。文字列は渡せない。
- module の直下に、request をまたいで変わる値（`let`、cache）を置かない。別のテナントに漏れるためである。
- 重複が日常的に起こる登録（既読など）は `ON CONFLICT` で書く。transaction の外で失敗した接続は作り直すので、遅くなる。
- 画面からは `hc<ApiOf<typeof bbsRoutes>>` で型付きの client を作れる（`apps/web` に `hono` の依存を足すこと）。

### 2.3 分離テスト

`apps/server/test/isolation/bbs.ts` を足す。登録は不要。

```ts
export default defineIsolationCases({
  // 1 つのテナントにデータを作る。2 つのテナントで、case ごとに実行される。ctx.user は DB にいる人
  setup: async (ctx) => {
    const post = await createPost(ctx, { title: `投稿 ${randomUUID()}` });
    return { postId: post.id, title: post.title };
  },
  // そのままで成功する request を書く。ID は setup の値を使う
  cases: [
    { route: listPostsRoute, request: () => ({ query: {} }) },
    { route: getPostRoute, request: (d) => ({ params: { postId: d.postId } }) },
  ],
});
```

```bash
npm run local -- exec --ops -- npm run test:db                    # すべて
npm run local -- exec --ops -- npm run test:db -- test/isolation  # 分離テストだけ
```

迷いやすい書き方:

| 場合 | 書き方 |
|---|---|
| 別の人が作ったデータへの操作（回答、確認） | `setup` の中で `withUser(ctx, { id, permissions })` を使い、別の人として作る |
| 締め切り後など、過去の状態が必要 | `setup` の中で `{ ...ctx, now: 過去の日時 }` を service に渡す |
| 絞り込みの ID（`?facilityId=`） | 存在を確かめ、なければ 404 か 400 にする。0 件の 200 は不合格になる |
| 配列の ID | 2 つのテナントで同じ件数にする |
| union（種類ごとに項目が違う） | `z.discriminatedUnion` にして、種類ごとに case を書く。1 つの値が複数の選択肢に合う union は失敗する |
| 応答に出る項目（件名、本文など） | `setup` の戻り値に入れる。返さない値が別テナントに漏れても調べられない |

自動で確かめること:

- `params`、`query`、`json` の UUID を 1 つずつ別テナントの値に置き換えると 404 か 400 になり、両方の DB が変わらない。
- 元の request は、どちらのテナントでも成功する。path の誤りで常に 404 になる case は、ここで失敗する。
- 成功した後にもう一度攻撃しても、漏えいも DB の変化も起きない。module に残した接続や cache による漏えいを見つけるためである。この 2 回目は、状態が変わって 409 などになってもよいので、4xx なら合格とする（2xx と 5xx は不合格）。
- 2 つのテナントの正常な request を同時に送ることを 3 回繰り返し、どちらも成功して相手の値が混ざらない。書き込む API は、両方の DB が変わる。module に置いた context の取り違えを見つけるためである。
- UUID でない項目に、`setup` の ID を含む値を入れると失敗する。
- どの応答にも、別テナントのデータ（`setup` の戻り値のうち、UUID と 8 文字以上の文字列）が含まれない。
- `setup` は、テナントごとに違う値を返す。返さないと漏えいを調べられないので、失敗にする。`setup` は 1 つの case で 4 回ずつ呼ばれるので、一意な項目の値は毎回変える。
- `apiRoutes` のすべての API に case があり、UUID のすべての項目に値が入っている。公開とシステム管理の API は、`test/isolation/exempt.ts` に理由を書いて対象外にする。

確かめないこと: 同じテナントの中の権限、S3 の中身、一覧の cursor の改変。ファイルの保存先は偽の部品（`test/support/object-store.ts`）で、URL に入る key は応答として調べる。機能ごとのテストに書く。worker の job は、`test/isolation/jobs/` の case で同じように確かめる（[非同期処理とメール送信](async-mail.md) 2.4）。

DB を使うほかのテストは、`test/` に `*.test.ts` を置き、`createTestTenants(2)` でテナントを作る。

## 3. 接続のしくみ

```mermaid
sequenceDiagram
    participant A as 認証
    participant M as TenantConnections
    participant C as 共通 DB
    participant S as SSM
    participant T as テナント DB
    A->>M: open(tenant ID, 認証前の context)
    M->>C: 状態を毎回確認
    Note over M: active でなければ拒否し、pool を閉じる
    opt pool に空いた接続がない
        M->>S: password（memory になければ読む）
        M->>T: テナント用の user で接続
        M->>T: user、DB 名、tenant ID、schema_version を照合
        Note over M,T: 違えば接続を捨てて失敗
    end
    M-->>A: TenantContext
```

| 状況 | `TenantUnavailableError` の理由 | API の応答 |
|---|---|---|
| ID の形式が違う、存在しない | `not_found` | 401 |
| 作成待ち、停止中 | `provisioning`、`suspended` | 401 |
| migration が終わっていない、検査に通っていない | `schema_outdated` | 503 |
| DB の中の tenant ID が違う | `identity_mismatch` | 503 |
| 接続できない | `connection_failed` | 503 |

- `ctx.db` は問い合わせだけを公開し、pool は取り出せない。
- `ctx.objects` は、このテナントのファイルだけを扱う部品である。`platform/storage` だけが中身を使える（[ファイルの保存](file-storage.md)）。
- transaction の外に戻っていない接続と、失敗した接続は、使い回さずに捨てる。
- transaction の中の query の失敗を握りつぶした場合、commit は error になる。
- 終わった transaction の `tx` を使うと error になる。
- `ctx` と `tx` を受け取る共通部品（監査ログ、job の登録）は、最初に `assertSameTenant(ctx, tx)` を呼ぶ。
- `open` は base の `now` と `request` を写し、`log` には tenant ID を付ける。`tenant` か `user` を持つ context は base にできない。
- `buildTenantContext`（`open` と ops の `withOpsTenant` が呼ぶ）が作った `tenant`、`db`、`objects` の組、`withUser` が作った `user` と `tenant` の組を覚えておき、認可（`authorize`）と `assertSameTenant` で照合する。値を差し替えた context は拒否する。`{ ...ctx, now }` は使える。`tenant` と `user` は、作り直すと型の error にもなる。
- SQL は 15 秒、lock 待ちは 5 秒、transaction の中の放置は 30 秒で打ち切る。DB が応答しない場合も、20 秒で失敗して接続を捨てる。

残る危険: すでに開いている接続には、`schema_version` の取り消しが届かない（最長 10 分で閉じる）。テナントの停止は、次の `open` から効く。

## 4. ops

| command | 内容 | 必要な認証情報 |
|---|---|---|
| `npm run ops -- bootstrap` | ops 用と共通 DB 用の user、共通 DB を作る | master（`PGUSER`、`PGPASSWORD`） |
| `npm run ops -- migrate` | 共通 DB、全テナント（停止中を含む）の順に適用する | SSM の読み取り |
| `npm run ops -- provision` | 作成待ちのテナントの DB と user を作り、最初の管理者を登録して利用中にする（[システム管理](tenant-admin.md) 6 章） | SSM の読み書き |
| `npm run ops -- tenant-admin-invite` | テナント管理者への招待の再送と、利用が始まる前の宛先の訂正（[システム管理](tenant-admin.md) 7 章） | SSM の読み取り |
| `npm run ops -- jobs`、`npm run ops -- redrive-jobs` | 失敗した job の確認と戻し（[非同期処理とメール送信](async-mail.md) 5 章） | SSM の読み取り |
| `npm run ops -- system-admin-create`、`system-admin-reset`、`system-admin-disable` | システム管理者の作成、再設定、無効化（[システム管理](tenant-admin.md) 2 章） | SSM の読み取り |
| `npm run ops -- seed` | テナント `alpha` と `beta`、確認用のユーザーを作る（[認証](auth.md) 9 章）。local だけ | 同上 |

local では次の順に実行する。どれも繰り返し実行できる。

```bash
npm run local -- exec --ops -- npm run ops -- bootstrap
npm run local -- exec -- npm run ops -- seed
```

```mermaid
flowchart TD
    L["advisory lock"] --> S["password を作って SSM に保管"] --> R["user を作る"] --> D["DB を、接続を閉じた状態で作る"]
    D --> V["PUBLIC の権限を外してから接続を開ける"] --> M["migration<br/>（1 つの transaction）"]
    M --> G["区分どおりに権限を与え、検査する"]
    G -->|"通った"| O["schema_version を更新"] --> U["最初の管理者を登録<br/>（テナント DB の 1 つの transaction）"] --> A["利用中にする"]
    G -->|"違反"| X["schema_version を null にし、利用を止める"]
```

- 途中で止まっても、再実行すれば続きから進む。
- 最初の管理者の情報（`initial_admin`）は、DB を作る前に形式を検証する。情報がないテナント（`seed`、テスト）は、登録を飛ばす。
- 管理者の登録と招待の再送は、ops 用の user の接続から、アプリと同じ `TenantContext` を作って行う（`withOpsTenant`）。`tenant_info` の ID と DB 名を照合する。ファイルは使えない。
- `migrate` は、job の queue と定期実行の定義も反映する。
- `migrate` は失敗したテナントで止まる。失敗したテナントと未実行のテナントは、新しい version のアプリでは 503 になる。ほかのテナントは使える。
- migration の lock 待ちは 3 秒で打ち切り、間隔を空けて 5 回まで試す。長く待つと、その間アプリの問い合わせも止まるためである。
- 共通 DB の検査に通らなくても、アプリは共通 DB を使い続ける。`migrate` が失敗したら、deploy を必ず止める（T-47）。
- migration の前後に、適用済みの履歴が code と一致することを確かめる。古い日時の file の追加、適用済みの file の書き換えは失敗する。
- 検査: ほかの user がこの DB に接続できない、アプリ用の user がほかの DB に接続できない（`postgres`、`template1` を含む）、属性と所属、余分な権限がないこと。`SECURITY DEFINER` の function、large object、既定の権限の変更（`ALTER DEFAULT PRIVILEGES`）がないこと。
- large object を作る関数の実行権限は、RDS の master では外せない。アプリ用の user が作ると（通常の code では作らない）、次の `migrate` の検査で、そのテナントが止まる。ops で `SET ROLE` してその user になり、消してから `migrate` をやり直す。
- アプリ用の user は、自分の password と設定を変えられる（PostgreSQL の仕様）。SQL injection で変えられると、そのテナントだけが使えなくなる。`migrate` を実行すると元に戻る。
- password は SCRAM の形に変換して DB に渡し、平文を DB の log に残さない。
- error は code と制約名だけを表示する。

| SSM の path | 読む側 |
|---|---|
| `/groupware-lab/ops/db-password` | ops だけ |
| `/groupware-lab/app/control/db-password`、`/groupware-lab/app/tenants/{tenant ID}/db-password` | API、worker、ops |

実 AWS の誤操作を防ぐため、`AWS_TARGET`（既定は `local`）が `local` のときは、`AWS_ENDPOINT_URL` と `DB_HOST` が Floci を指していなければ起動しない。AWS で動かすときだけ `AWS_TARGET=aws` にする。

## 5. 確認した結果

2026-12-26 に、Floci の PostgreSQL 18.7（master は superuser ではない）で確認した。自動テストは `apps/server/test/` にある。

- `postgres`、`template1`、master と同名の DB は master が所有しており、`PUBLIC` の `CONNECT` を外せる。`rdsadmin` は最初から接続できない。実際の RDS では T-52 で確認する。
- アプリ用の user から `pg_database` と `pg_roles` は見えるため、ほかのテナントの内部の ID は分かる。テナントのコードと名前は現れない。ID は推測できない値だが、秘密としては扱わない。
- テナントごとの DB user は必要と判断した。user が共通だと、`CONNECT` の権限でテナントを分けられず、接続先を誤っても DB が拒否しないためである。

## 6. lint で守ること

| 規則 | 内容 |
|---|---|
| `platform-public-only` | `platform` の各部品は `index.ts` からだけ使う。外部キーのための参照は `schema.ts` の 1 file だけ |
| `control-db-restricted` | 共通 DB は `control`、`entry`、一部の `platform` だけが使う |
| `tenant-connection-restricted` | テナントの接続を開けるのは `entry` と、認証、job などの `platform` だけ |
| `ops-only-from-entry`、`secrets-restricted`、`object-store-restricted` | 強い権限、秘密情報、S3 の操作の参照元を限る |
| `entry-imports` | `entry` は機能の `routes.ts`、`jobs.ts`、`index.ts` だけを使う |
| `no-unsafe-sql` | `sql` は tag、`sql.join`、`sql.identifier`（文字列を直接書く）、`sql.empty` だけ。`execute` への文字列、SQL の `now()`、`begin`、接続に残る設定と lock を禁止する |
| `no-module-state` | `features` と `control` の module 直下に変わる値を置くこと、module 直下の値を書き換えることを禁止する |
| `no-schema-reexport` | `schema.ts` と `schema/` から、ほかの file の table を再 export することを禁止する（機能の `schema/index.ts` が自分の directory をまとめるのは許す） |
| `no-raw-table` | `pgTable` と `timestamp` の代わりに、共通の部品を使う |
| `raw-sql-jobs-only` | SQL の文字列をそのまま送る口（`db/raw.ts`）は `platform/jobs` だけが使う |
| `no-direct-network` | `fetch` などの直接の通信を禁止する。外部の通信は `platform` の部品を使う |
| `no-forged-context` | `as TenantContext` などの型の偽装と、`as never`、`as typeof`、`as Parameters<…>` を禁止する |
| `no-direct-route`、`define-route-in-routes` | API は `routes.ts` の `defineRoute` だけで定義する |

`tools/lint/` のテストで、違反する code が error になることを確かめている。
