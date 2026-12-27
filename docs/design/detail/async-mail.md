# 非同期処理とメール送信

- 対象: T-14（Issue #28）。`platform/jobs`、`platform/mail`、`entry/worker.ts`、`entry/jobs.ts`。方式の理由は[基本設計書](../basic-design.md) 6 章による
- 機能を作るタスクは、**2 章だけ**を読めばよい

## 1. 結論

| 論点 | 結論 |
|---|---|
| 登録 | `enqueue(ctx, tx, …)`。業務の変更と同じ transaction で登録し、取り消されれば job も残らない |
| テナント | job はテナントの DB に置く。worker は実行のたびに、共通 DB で「利用中」を確かめてから接続する |
| 二重実行 | DB だけを変える job は、業務の変更と job の完了を 1 つの transaction で commit する。途中で止まっても、2 回実行されても、結果は 1 回分になる |
| メール | **少なくとも 1 回**送る。まれに同じメールが 2 通届く（4 章） |
| 失敗 | 間隔を空けて 8 回まで再試行し、超えたら失敗用の queue（`dead_letter`）に移す。ops で確認し、戻せる |
| 定期実行 | job の定義に cron（日本時間）を書く。worker が複数あっても、1 回だけ登録される |
| 本文と個人情報 | job には ID だけを入れる。型と実行時の両方で確かめる |

```mermaid
flowchart LR
    subgraph API["API"]
        S["service"] --> E["enqueue(ctx, tx, …)"]
    end
    subgraph T["テナントの DB"]
        B[("業務の table")]
        J[("job<br/>schema: pgboss")]
        D[("dead_letter")]
    end
    subgraph W["worker"]
        H["handleJob"]
        M["handleMailJob"]
    end
    S --> B
    E -->|"同じ transaction"| J
    J -->|"5 秒ごとに確認"| H & M
    H -->|"変更と完了を<br/>同じ transaction で"| B
    M -->|"送信"| SES["SES"]
    J -->|"再試行の上限を超えた"| D
```

## 2. 機能を追加する手順

例は、投稿の掲載を知らせるメール（`bbs`）。

### 2.1 job を定義して登録する

定義は `features/bbs/job-types.ts` に、処理は `features/bbs/jobs.ts` に書く。service が定義を、処理が service を参照するので、分けないと循環する。

```ts
// job-types.ts
export const postPublishedJob = defineJob({
  name: 'bbs.post_published',
  data: { postId: jobField.id(), userId: jobField.id() },
});

// service.ts
await ctx.db.transaction(async (tx) => {
  const post = await insertPost(ctx, tx, input);
  await enqueueMany(ctx, tx, postPublishedJob, userIds.map((userId) => ({ postId: post.id, userId })));
});
```

- `data` に使えるのは `jobField` の部品（`id`、`ids`、`flag`、`count`、`instant`、`date`、`oneOf`、`loginId`）だけ。`loginId` は、パスワードの再設定の申請だけに使う。
- 1 件なら `enqueue(ctx, tx, job, data)`。実行を遅らせるには、最後の引数に `{ startAfter: 日時 }` を渡す。
- 共通 DB の job は `defineControlJob`、`enqueueControl(ctx, tx, …)`、`handleControlJob` を使う。メールを送る場合は `handleControlMailJob` を使う（動きは `handleMailJob` と同じ）。メール以外の外部の通信は `handleControlExternalJob` を使う（`tx` は渡されない。実例は `control/tenants/jobs.ts`）。実例は `platform/auth/jobs.ts`（期限切れの session などを 10 分ごとに消す）と `platform/auth/system/jobs.ts`。

### 2.2 処理を書く

```ts
// jobs.ts
export const bbsJobs = [
  // DB だけを変える job。渡された tx で変更する
  handleJob(closeExpiredPostsJob, async (ctx, tx) => {
    await closeExpiredPosts(ctx, tx);
  }),
  // 1 人に 1 通のメールを送る job。送らないときは null を返す
  handleMailJob(postPublishedJob, async (ctx, tx, { postId, userId }) => {
    const user = await findMailRecipient(ctx, tx, userId);
    const post = await findVisiblePost(ctx, tx, postId, userId);
    if (!user || !post) return null;
    return mail(postPublishedMail, user.email, { url: `/bbs/posts/${post.id}` });
  }),
] as const;
```

```ts
// entry/jobs.ts に 1 行足す
export const tenantJobs = [...bbsJobs] as const satisfies readonly TenantJobHandler[];
```

| 種類 | 使う場合 | 2 回実行されたとき |
|---|---|---|
| `handleJob` | DB だけを変える | 結果は 1 回分になる。何もしなくてよい |
| `handleMailJob` | メールを送る | 渡された `tx` の変更は commit されてから送信する。再試行では最初からやり直す |
| `handleExternalJob`、`handleControlExternalJob` | S3 の削除、event の送信など、メール以外の外部の通信 | **自分で、何度実行しても同じ結果になるように作る**。`tx` は渡されない |

- 登録してから時間がたっているので、対象の状態、権限、宛先を必ず読み直す。なければ何もせずに終える。
- 1 つの job で送るメールは 1 通だけにする。複数の宛先を 1 つの job にすると、途中の失敗で、送信済みの人にもう一度届く。
- `handleJob` の中で外部の通信をしない。`fetch` は lint が error にする。
- 1 回の実行は 120 秒まで。長い処理は分けるか、`defineJob` の `timeoutSeconds`（最大 300）を指定する。ほかの job の終わりを待つ時間も含む。
- 定期実行は、`defineJob({ name, data: {}, schedule: '0 3 * * *' })`。日本時間で、テナントごとに 1 回動く。worker が止まっていて逃した分は、再開したときに 1 回だけ動く。

### 2.3 メールの template を足す

```ts
// features/bbs/mails.ts
export const postPublishedMail = defineMailTemplate({
  subject: 'お知らせが掲載されました',
  params: { url: mailField.url() },
  body: ({ url }) => `お知らせが掲載されました。\n次の URL からご確認ください。\n\n${url}\n`,
});
```

- 件名は固定の文字列だけ。投稿の件名や氏名は、件名にも本文にも入れない（[認証・認可](../auth-and-permissions.md) 8 章）。
- `mailField.url()` には、画面の path（`/bbs/posts/…`）を渡す。`APP_ORIGIN` を付けた URL になる。
- 形式は text だけ。HTML は作らない。

### 2.4 確認する

```bash
npm run local -- exec -- npm run ops -- migrate   # 定義した job の queue と定期実行を、DB に反映する
npm run local -- exec -- npm run dev:worker       # worker を起動する
npm run local -- mails                            # local で送ったメールを見る
```

`apps/server/test/isolation/jobs/bbs.ts` に、job ごとの分離テストの case を足す。ないと失敗する。

```ts
export default defineJobIsolationCases({
  setup: async (ctx) => ({ postId: (await createPost(ctx, …)).id, userId: ctx.user.id }),
  cases: [{ handler: bbsJobs[1], data: (d) => ({ postId: d.postId, userId: d.userId }) }],
});
```

登録した後に権限を失った人へ送らないことは、分離テストでは調べない。機能のテストに書く。

## 3. しくみ

- worker は、共通 DB と、利用中のテナントの DB ごとに pg-boss を 1 つ動かす。15 秒ごとにテナントの一覧を読み直し、増えた分を始め、停止した分を止める。1 つの DB につながらなくても、ほかは動き続ける。
- `enqueue` は、pg-boss の登録の SQL を渡された `tx` で実行する。別の接続を使わないので、pool が 1 本でも止まらない。
- job には、登録した request の ID を付ける。worker のログの `originRequestId` で、元の request のログと結び付く。

### 3.1 途中で止まった場合と、二重実行

```mermaid
sequenceDiagram
    participant A as worker 1
    participant T as テナント DB
    participant B as worker 2
    A->>T: job を取り出す（試行 1）
    Note over A: 応答しなくなる
    Note over T: 期限（既定 120 秒）を過ぎると、再試行の待ちに戻る
    B->>T: 取り出す（試行 2）
    B->>T: 業務の変更と、試行 2 の完了を commit
    A->>T: 遅れて、業務の変更と、試行 1 の完了
    T-->>A: 試行 1 はもう有効でない。業務の変更ごと取り消す
```

- 期限切れは 60 秒ごとに調べる。worker が落ちた job は、期限の後、再試行の間隔を空けて実行される。
- SIGTERM を受けると新しい job を取り出さず、実行中のものを 20 秒まで待つ。順番を待っていた job は始めない。間に合わなければ、期限切れと同じ扱いになる。process は 28 秒以内に終わる（ECS は 30 秒で強制終了する）。stdout の読み手が消えていても終了する。最後の log の書き込みの結果を最大 200ms 待つため、直接 `process.exit` を呼ばず `exitAfterLog` を使う（[コンテナ](container.md) 4 章）。

### 3.2 再試行と保存期間

| 項目 | 値 |
|---|---|
| 再試行 | 8 回（最初の実行を含めて 9 回）。30〜60 秒から倍に増やし、最大 1 時間。約 2〜4 時間の障害に耐える |
| 完了、失敗した job | 7 日で消す。`jobField.loginId` を持つ job は 1 日（`dead_letter` に移った分は 30 日） |
| 実行されないままの job | 14 日で消す |
| `dead_letter` の job | 30 日で消す |
| 同時に実行する数 | テナントの DB ごとに 2、共通 DB は 1（7 章） |

### 3.3 停止中のテナント

| 状況 | 動作 |
|---|---|
| 実行を待つ job | 取り出さない。再開すると実行する。14 日を過ぎた分は、再開した後に実行されずに消えることがある |
| 定期実行 | 動かない。再開すると、逃した分を 1 回だけ実行する |
| 実行中に停止された job | 始めた処理は最後まで進む。メールと外部の通信は完了を記録できず、再開した後にもう一度実行される |

必ず行う処理（S3 の object の削除など）は、1 件ずつの job だけに頼らず、定期実行で対象を探す形にする。実例は `platform/storage/jobs.ts`。

## 4. メールを「少なくとも 1 回」にした理由

SES への送信と DB の commit は、1 つの transaction にできない。送信の直後に worker が落ちると、送れたかどうかを DB から判断できないため、どちらかを選ぶ必要がある。

| 方式 | 起きること | 判断 |
|---|---|---|
| 送信の**後**に完了を記録する（少なくとも 1 回） | まれに、同じ内容が 2 通届く | 採用。害が小さい |
| 送信の**前**に完了を記録する（多くとも 1 回） | まれに、1 通も届かず、誰も気づかない | 不採用。パスワードの再設定や承認の依頼が届かないと、利用者が困る |

- **送信に成功した直後に worker が落ちると、期限の後の再試行で、もう 1 通送る。** SES の応答が時間切れになり、実際には送れていた場合も同じである。
- SES の API には二重送信を防ぐ指定がない。SDK の自動の再試行は止め、再試行は job だけで行う。
- `handleMailJob` は、本文を作る transaction を commit してから送る。再設定の token のように、送る前に保存が要る値は渡された `tx` で保存する。再試行では token も作り直すので、先に届いたメールの URL は使えなくなる。

## 5. 失敗した job の確認と戻し

```bash
npm run ops -- jobs                                     # 失敗した job を、DB ごとに新しい順で 100 件まで表示する
npm run ops -- redrive-jobs <テナント ID | control> [job 名]   # 原因を直した後、元の queue に戻す
```

- 表示するのは、job の名前、ID、日時、error の名前と code だけ。job の data と、error の message は表示も保存もしない。原因は、ログを `jobId` で探す。
- 戻した件数は、共通 DB の監査ログ（`ops.jobs_redriven`）に残る。
- メールの job を戻すと、すでに届いている人にもう一度届くことがある。

| ログの `event` | 内容 |
|---|---|
| `job_failed`（warn） | 失敗し、再試行する |
| `job_dead_lettered`（error） | 再試行の上限を超えた |
| `job_status`（info） | DB ごとに 5 分ごと。`target`、`deadLetterCount`、`readyCount`、`oldestReadySeconds` |
| `job_worker_warning`（warn） | 期限を過ぎても終わらない処理、遅い問い合わせなど。種類、job の名前、ID だけを出す |
| `job_worker_error`、`job_worker_start_failed`、`job_refresh_failed`（error） | worker 自身の失敗。同じ内容は 1 分に 1 回まで |

**監視には `job_status` を使う。** worker が落ちて上限を超えた job は、`job_dead_lettered` を出さずに `dead_letter` に移る。`job_status` が出ないことも、worker の停止として検知する。

## 6. DB の権限

pg-boss の table は、業務の table とは別の schema `pgboss` に置く。schema は migration で作り、queue と定期実行は `ops -- migrate` で反映する。アプリ用の user に与えるのは次の権限だけで、schema の変更はできない。余分な権限も不足も、`migrate` の検査で失敗になる。

| 対象 | 権限 | 理由 |
|---|---|---|
| `job` | `SELECT`、`INSERT` | 登録と取り出し |
| `job_common`（job の実体） | `SELECT`、`INSERT`、`UPDATE`、`DELETE` | 状態の更新、保存期間を過ぎた job の削除 |
| `queue` | `SELECT`、`INSERT`、一部の列の `UPDATE` | 設定の参照と、保守の日時と件数の記録。再試行の回数や保存先などの設定の列は変えられない。`INSERT` は、起動時に pg-boss が内部の queue の有無を確かめる `create_queue` に要る |
| `version`、`schedule` | `SELECT`、一部の列の `UPDATE` | 保守と定期実行を、複数の worker の 1 つだけが行うための記録 |
| `job_dependency` | `SELECT`、`DELETE` | 古い job の削除のときに使われる |
| `instance` | `SELECT`、`DELETE`、1 列の `UPDATE` | 古い行の掃除（行の lock に `UPDATE` の権限が要る） |
| `job_now()`、`create_queue(text, jsonb)` | `EXECUTE` | 日時の取得と、起動時の確認 |

- 業務の table で `DELETE` を禁止しているのは、利用者のデータと記録を守るためである。job は処理が済めば不要な一時データなので、`pgboss` だけに `DELETE` を許す。業務の table の区分（[データモデル](../data-model.md) 3.3）は変えない。
- job が消えても困らないように、残すべき記録は業務の table と監査ログに書く。
- ops の処理は、アプリ用の user が書ける値を信用しない。`migrate` は migration の前と queue の反映の前に、`redrive-jobs` は最初に、queue の定義を検査し、正しくなければ中止する。pg-boss を上げるときも、この前提を確かめる。
- worker が乗っ取られると、そのテナントの job の改変や削除ができる。

## 7. 接続数と DB の負荷

- **接続は増えない。** pg-boss は pool を持たず、[基本設計書](../basic-design.md) 4.4 の pool（共通 2、テナントごとに 4）を使う。handler はテナントの DB ごとに同時に 2 つまでなので、残りを取り出しと保守に使える。共通 DB は 1 つまでにする。テナントの job も 1 文ごとに共通 DB の接続を使うので、共通 DB の job で埋めると、全テナントが止まるためである。
- 取り出しは、job の種類ごとに 5 秒に 1 回の問い合わせになる。テナントの DB への 1 文ごとに、共通 DB で状態を確かめる問い合わせが 1 つ付く。

| 条件（計算値） | テナントの DB | 共通 DB |
|---|---|---|
| 10 種類、2 テナント | 約 4 回/秒 | 約 4 回/秒 |
| 20 種類、10 テナント | 約 40 回/秒 | 約 40 回/秒 |

ほかに、保守、定期実行の確認などが、DB ごとに約 0.25 回/秒ある。deploy 中は一時的に 2 倍になる。

2 テナントの想定では問題にならない。種類 × テナント数が 200 を超えたら、`worker.ts` の `polling` を延ばすか、worker を分ける。PostgreSQL の `LISTEN/NOTIFY` は、テナントごとに接続を 1 本占有するため使わない。

## 8. pg-boss を上げるとき

1. `package.json` の版を上げて `npm run test:db` を実行する。schema の版が変わると、`test/jobs/schema.test.ts` が失敗する。
2. `getMigrationPlans('pgboss', 前の版)` の SQL から `BEGIN`、`COMMIT`、`SET LOCAL`、advisory lock を除き、tenant と control の両方に custom migration を足す。pg-boss の SQL には queue の値を使うものがあるので、**migration の先頭に次の SQL を書く**（動いているアプリが、検査の後に行を足せないようにする）。

   ```sql
   LOCK TABLE pgboss.queue IN SHARE ROW EXCLUSIVE MODE;
   DO $$ BEGIN
     IF EXISTS (SELECT 1 FROM pgboss.queue WHERE table_name <> 'job_common' OR partition) THEN
       RAISE EXCEPTION 'queue の定義が正しくありません';
     END IF;
   END $$;
   ```

3. table、列、function が増えたら、`platform/ops/pgboss-grants.ts` の表を見直す。列の権限が足りないと、worker が `job_worker_error` を出し、`test/jobs/worker.test.ts` が失敗する。

pg-boss は起動時に schema の版を比べる。migration の後に古い版のアプリを起動すると、job の登録と実行が失敗するので、migration と deploy の間を空けない。

## 9. local での確認

- local の送信元は `no-reply@groupware.example.com`。Floci は、domain の identity を検証済みにしないため、address の identity を使う。
- メールは外に送られず、Floci が保持する。`npm run local -- mails [件数]` で表示する。
- `AWS_TARGET=local` のとき、SES の endpoint が Floci でなければ worker は起動しない。

## 10. 確認していないことと、残る危険

- 実際の SES からの送信、迷惑メールの判定、送信の上限（T-52）。
- bounce と苦情の自動処理は作っていない。SES の抑制リストに任せる。
- 処理が終わらないと、期限の後もその種類の job は次に進まない。2 つ（共通 DB は 1 つ）重なると、その DB のすべての job が止まり、待っている job は試行を使っていく。`job_worker_warning` と `oldestReadySeconds` で気づき、worker を再起動する。`dead_letter` に移った分は戻す。
- 登録の件数に上限はない。1 つのテナントが大量に登録すると、そのテナントのほかの job が遅れ、アカウント全体で共有する SES の送信の上限にも近づく。登録する機能の側で回数を制限する（11 章）。

## 11. 後のタスクへの引き継ぎ

| タスク | 内容 |
|---|---|
| T-20、T-21 | メールは 1 人に 1 job とし、`enqueueMany` で登録する。一斉の通知を繰り返せないように、回数を制限する |
| T-44 | `infra/modules/worker` を dev と prod に配線する。`MAIL_FROM` に `module.mail` の `sender_address`、`APP_ORIGIN` に `https://{domain}` を渡す。configuration set は identity の既定が使われるので、渡さなくてよい。`restrict_mail_sender` は既定（true）のままにする |
| T-45 | `job_status` から、`deadLetterCount` と `oldestReadySeconds` を通知の条件にする。worker の log group は `/ecs-worker/gwlab` |
| T-46 | 個別の復元では、復元した時点の未完了の job がもう一度実行される。worker を動かす前に、残す job を決める |
| T-52 | 実際の SES で送信と、1 秒あたりと 1 日の送信の上限を確かめる |
