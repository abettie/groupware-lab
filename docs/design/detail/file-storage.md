# ファイルの保存

- 対象: T-15（Issue #38、画面の部品は #39）。`packages/contract/src/common/file.ts`、`platform/object-store`、`platform/storage`、`infra/modules/storage`
- 方式の理由は[基本設計書](../basic-design.md) 5.2、データの扱いは[データモデル](../data-model.md) 4 章による
- 機能を作るタスクは、**2 章だけ**を読めばよい

## 1. 結論

| 論点 | 結論 |
|---|---|
| 経路 | ブラウザーと S3 が直接送受信する。API は署名付き URL だけを渡す |
| 送信の方式 | 小さいファイルも含めて、すべて S3 の分割送信（multipart upload）にする。1 part は 16 MiB |
| 保存先 | `tenants/{tenant ID}/files/{file ID}`。毎回 server が `ctx` から作り、DB にも保存しない |
| 完了 | API が実物の大きさを確かめてから、S3 の上でファイルを完成させる。ブラウザーだけでは完成できない |
| 上書き | できない。完成した後は、送信用の URL も使えない |
| 取得 | 各機能が認可した後に、5 分だけ使える URL を渡す。必ずダウンロードになる |
| 削除 | DB の記録は残し、実体は 30 日後に worker が消す（C-1） |

```mermaid
flowchart LR
    B["ブラウザー"]
    subgraph API["API、worker"]
        F["機能<br/>（認可）"] --> S["platform/storage<br/>記録、制限、状態"]
        S --> O["platform/object-store<br/>key を作る唯一の場所"]
    end
    S --> DB[("テナントの DB<br/>files")]
    O -->|"開始、完了、削除"| S3[("S3")]
    B -->|"署名付き URL"| S3
    B --> F
```

## 2. 機能から使う方法

例は掲示板（`bbs`）。

```mermaid
sequenceDiagram
    participant B as ブラウザー
    participant F as 機能の API
    participant C as 共通の API<br/>（/api/uploads）
    participant T as テナント DB
    participant S as S3
    B->>F: 送信の開始（名前、大きさ）
    F->>T: startUpload: 制限を確かめ「送信中」で記録
    F->>S: 分割送信を開始
    F-->>B: file ID、part の数
    loop part ごと
        B->>C: URL の要求（本人だけ）
        C-->>B: 署名付き URL（15 分）
        B->>S: PUT
    end
    B->>C: 完了の通知
    C->>S: part の大きさを照合し、完成させる
    C->>S: 実物の大きさと版の ID を確認
    C->>T: 「利用可」にする
    B->>F: 投稿の保存（file ID の配列）
    F->>T: 投稿と attachFiles を同じ transaction で
    B->>F: 取得の要求
    F->>T: 投稿を見られるか、その投稿の添付かを確認
    F-->>B: createDownloadUrl の URL（5 分）
    B->>S: ダウンロード
```

### 2.1 用途を決める

`packages/contract/src/common/file.ts` の `filePurposes` にある名前を使う。上限の大きさは用途ごとに決まる。

| 用途 | 機能 | 1 ファイルの上限 |
|---|---|---|
| `bbs`、`announcement`、`message`、`circular` | 添付 | 100 MB |
| `file` | ファイル共有 | 2 GB |

1 MB は 1,024 × 1,024 byte で数える。

### 2.2 送信の開始の API を足す

```ts
// features/bbs/routes.ts
export const startPostUploadRoute = defineRoute({
  method: 'post',
  path: '/api/posts/uploads',
  access: { permission: 'bbs.use' }, // 書き込みの権限
  audit: 'none',
  request: { json: StartUploadInput },
  response: StartUploadOutput,
  status: 201,
  handler: (ctx, { json }) => startUpload(ctx, { purpose: 'bbs', ...json }),
});
```

- `purpose` は code に固定で書き、画面から受け取らない。
- `startUpload` は S3 と通信するので、transaction の中で呼ばない。
- part の URL、完了、取り消しの API は共通のものがある（3 章）。機能では作らない。

### 2.3 添付する

```ts
// 入力の schema
fileIds: AttachmentIds, // 重複なし、10 件まで

// service.ts。業務の変更と同じ transaction で呼ぶ
await ctx.db.transaction(async (tx) => {
  const post = await insertPost(ctx, tx, input);
  await attachFiles(ctx, tx, { purpose: 'bbs', fileIds: input.fileIds });
  await insertPostAttachments(tx, post.id, input.fileIds); // 機能ごとの対応表
});
```

- 自分が送信し、完了していて、同じ用途で、まだ使っていないファイルだけを受け付ける。1 件でも違えば 404 で、何も変わらない。
- 404 の例外は受け止めず、transaction ごと取り消す。
- 編集で足す場合は、すでにある添付と合わせて 10 件以内かを機能が確かめる。
- 対応表は `file_id` を一意にする（[データモデル](../data-model.md) 2.3）。

### 2.4 一覧と取得の API

```ts
handler: async (ctx, { params }) => {
  // 1. 投稿を見られるか(visiblePost)。2. そのファイルが、この投稿の、外されていない添付か
  await assertPostAttachment(ctx, params.postId, params.fileId); // なければ 404
  return createDownloadUrl(ctx, { purpose: 'bbs', fileId: params.fileId });
},
```

- **`createDownloadUrl` は、添付先を見られるかを確かめない。** 先に機能が 1 と 2 の両方を確かめる。file ID だけで取得できる API は作らない。
- 応答は `DownloadOutput`。URL を持っている人は、期限まで取得できる。**URL をログ、通知、メールに入れない。**
- 名前と大きさの表示には `findFiles(ctx, db, { purpose, fileIds })` を使う。まとめて呼び、1 件ずつ呼ばない。

### 2.5 削除する

```ts
await deleteFiles(ctx, tx, { purpose: 'bbs', fileIds }); // 投稿の削除、添付を外す変更と同じ transaction で
```

その時点で取得できなくなり、30 日後に実体が消える。対応表の `deleted_at` は機能が入れる。

- `deleteFiles` は、誰の何の添付かを確かめない。`fileIds` には**対応表から引いた値だけ**を渡し、画面から受け取った値をそのまま渡さない。

### 2.6 テスト

DB を使うテストでは、`test/support/object-store.ts` の偽の保存先が使われる（S3 は要らない）。機能のテストでは、次を必ず確かめる。

| 確かめること | 期待する結果 |
|---|---|
| 添付先を見られない人の取得 | 404 |
| 別の投稿の ID と組み合わせた取得 | 404 |
| 投稿の削除、添付の取り外しの後の取得 | 404 |
| 他人が送信したファイルの添付 | 404 |
| 別の投稿の添付を指定した取り外し | 404 |

### 2.7 画面

```tsx
import { createUploader } from '../../shared/upload/index.ts';
import { AttachmentList, AttachmentsField } from '../../shared/ui/index.ts';

// 部品の外で 1 回だけ作る。startPostUpload は 2.2 の API を呼ぶ関数
const upload = createUploader({ start: startPostUpload });

// 入力。initialValues は fileIds: []（編集では、すでにある添付の ID）
<AttachmentsField
  label="添付ファイル"
  purpose="bbs"
  upload={upload}
  initialFiles={post.files} // 編集のときだけ。名前と大きさの表示に使う
  {...form.field('fileIds')}
/>;

// 一覧と取得。fetchPostDownload は 2.4 の API を呼ぶ関数
<AttachmentList
  label="添付ファイル"
  files={post.files}
  download={(fileId) => fetchPostDownload(post.id, fileId)}
/>;
```

- 選ぶとすぐに送信を始める（同時に 2 件、1 件につき 3 part）。通信の失敗は、part ごとに 3 回まで自動でやり直す。
- 送信中と失敗したファイルがある間は、`AppForm` は保存しない。送信中に画面を離れようとすると確認が出て、離れると中止する。
- 新しく送ったファイルを外すと、すぐに取り消す。すでにある添付は、保存するまで消えない。
- `form.reset()` を呼ぶと、送信中のものは中止し、まだ保存していないものは取り消す。`AppForm` の中で、`form.field()` と一緒に使う。
- 取得は新しい tab で開き、ダウンロードが始まると tab は閉じる。同じ tab で開くと、書きかけの入力があるときに「離れますか」と出て、S3 がエラーを返すと入力が失われるためである。
- 取得の API の応答に数秒かかると、ブラウザーが新しい tab を止める。その場合は「もう一度押してください」と表示する。

## 3. 共通の API

どれも、送信を始めた本人だけが使える。ほかの人、別のテナント、取り消し済みは 404 になる。

| API | 内容 | 主なエラー |
|---|---|---|
| `POST /api/uploads/{fileId}/parts` | part の番号（10 個まで）を渡し、URL を受け取る | 409 `invalid_state`（送信中ではない） |
| `POST /api/uploads/{fileId}/complete` | 完了の通知。2 回呼んでも結果は同じ | 409 `upload_incomplete`（part が足りない、大きさが違う） |
| `DELETE /api/uploads/{fileId}` | 添付する前の取り消し。実体は次の掃除で消える | 404（添付済み） |

`signed_in` で足りるのは、開始の API が機能ごとの権限を確かめており、これらは自分の送信だけを扱うためである。

## 4. データと状態

```mermaid
stateDiagram-v2
    [*] --> uploading: startUpload
    uploading --> available: 完了（大きさが一致）
    uploading --> purging: 取り消し、または開始から 24 時間
    available --> purging: 添付しないまま取り消し、または開始から 24 時間
    available --> 添付済み: attachFiles
    添付済み --> 削除待ち: deleteFiles
    削除待ち --> 添付済み: 運用者が戻す（30 日以内）
    削除待ち --> purging: 30 日
    purging --> purged: S3 から消した
```

- `status` の値は `uploading`、`available`、`purging`、`purged` の 4 つ。添付済みと削除待ちは、`available` のまま `attached_at` と `deleted_at` で表す。
- 行は消さない。S3 の key の列は持たない。テナントと file ID から決まるので、書き換えられた値で別のテナントのファイルを指すことがない。
- `purging` になったファイルは戻せない。運用者が戻す（T-46）ときは、`status` が `available` の行だけを対象にする。

### 掃除

`storage.purge` が 10 分ごとに動く。

1. 対象の行を lock して `purging` にする。使っている途中（添付の transaction が終わっていない）の行は飛ばす。
2. S3 の分割送信を中止し、object を消す。この順なら、完了の処理と重なっても残らない。
3. `purged` にする。

- 2 の前に `purging` にするので、その後の添付、完了、取得はすべて失敗する。使用中のファイルは消えない。
- 途中で止まった分は、次の実行が `purging` の行から続ける。消せないファイルがあっても、ほかは進める。最後に job を失敗にして、再試行と監視に任せる。
- worker には旧版を消す権限がない。誤って消しても、7 日以内なら旧版から戻せる。
- 停止中のテナントでは動かず、再開した後に続きから行う。

## 5. 制限

| 制限 | 値 | 確かめる場所 |
|---|---|---|
| 大きさ | 用途ごと（2.1） | 開始の API。part ごとの正確な大きさを URL の署名に含めるので、S3 も違う大きさを拒否する。完了でも実物を確かめる |
| 種類 | 実行される拡張子を拒否（D-9） | 画面と開始の API が同じ schema で確かめる。ダウンロードの名前は、検査した名前を server が付ける |
| テナントの合計 | 2.5 TB。送信中と削除待ちを含む | 開始の API。1 件ずつ順に確かめるので、同時に始めても超えない |
| 1 人が添付しないまま始められる数 | 24 時間で 100 件、合計 20 GB。取り消した分も数える | 開始の API（429） |
| 添付の数 | 1 件につき 10 個 | 機能の schema（`AttachmentIds`） |

- 100 件と 20 GB の制限は、開始と取り消しを繰り返して容量や費用を使う操作を防ぐために足した。添付すると数から外れる。
- 拡張子は、Windows やブラウザーが保存するときに落とす末尾の文字（`.`、空白、`:` など）を除いてから調べる。
- **中身から種類を判定しない。** D-9 の目的は誤って開くのを防ぐことで、名前を変えた実行ファイルは、そのままでは開いても実行されない。圧縮ファイルの中も調べない。

## 6. 署名付き URL

| | 送信（part ごと） | 取得 |
|---|---|---|
| 期限 | 15 分 | 5 分 |
| 固定するもの | method、key、part の番号、大きさ、分割送信の ID | method、key、版の ID、ファイル名、種類、`attachment` |
| 漏れた場合 | その part を送り直せる。完成はできない | 期限まで取得できる |

- HTML や SVG も `application/octet-stream` で保存し、`attachment` で返す。S3 はアプリと別の origin なので、開いてもアプリの権限では動かない。
- ファイル名は percent-encoding して入れる。改行や引用符で header を変えられない。
- URL を作る認証情報の期限が先に来ると、URL も早く切れる。画面は 403 を受けたら URL を取り直す。
- 停止したテナントや無効にしたユーザーも、発行済みの URL は期限まで使える。最長 15 分なので受け入れる。

### すべて分割送信にした理由

1 回の PUT で送る方式では、ブラウザーが object を直接作る。上書きを防ぐ条件と、完了の後に差し替えられていないかの確認が別に要る。分割送信なら、完成させる操作は API だけができる。小さいファイルの request が 1 回から 5 回（開始、part、part の一覧、完了、実物の確認）に増えるが、差は 100 万個で約 15 USD（1 回だけ）で、経路が 1 つになる利点の方が大きい。

## 7. bucket の設定

- CORS は、画面の origin からの `PUT` だけを許す。`GET` は画面の移動として行うので要らない。header も足さない。
- API の CSP の `connect-src` は、`'self'` とこの bucket の origin だけにする。
- 分割送信の開始に `INTELLIGENT_TIERING` を、完了に `If-None-Match: *` を付ける。後者がない書き込みは IAM policy が拒否する。
- local では、S3 の endpoint が `http://127.0.0.1:<port>` でなければ API は起動しない。AWS では endpoint の指定を拒否する。

## 8. テストと、確認していないこと

```bash
npm run local -- exec --ops -- npm run test:db   # 偽の保存先
npm run local -- exec --ops -- npm run test:s3   # Floci の S3 で、送信から掃除まで。CI では動かない
```

| Floci で違う点、確かめられない点 | 扱い |
|---|---|
| 分割送信の開始の条件（`s3:ObjectCreationOperation`）を評価できず、開始を拒否する | local だけ条件を外す（`restrict_multipart_upload = false`）。dev と prod で外すとテストが失敗する。AWS では T-52 で確かめる |
| 一覧の権限がないとき、ない object の確認は AWS では 403、Floci では 404 | 両方を「ない」と扱う |
| lifecycle は実行されない | 旧版と、止まった分割送信が消えることは T-52 で確かめる |
| 暗号化、Intelligent-Tiering への保存 | 指定が記録されることだけを確かめた |
| 保存先が HTTP | TLS の強制は T-52 で確かめる |
| 送信用の URL に、署名していない `x-amz-*` header（`x-amz-copy-source` など）を足した request | S3 の仕様では拒否される。T-52 で確かめる |

結合テスト（T-48 以降）の観点: 2 GB の送信、スマートフォンでの送信と取得、送信中の通信の切断、日本語と長いファイル名、上限の超過。

## 9. 残る危険

- API か worker の process が乗っ取られると、全テナントのファイルに及ぶ（[AWS のデータの設計](aws-data.md) 4 章）。
- 1 人が送信、添付、削除を繰り返すと、テナントの上限（2.5 TB）を埋めて、ほかの人の送信を止められる。削除した分も 30 日間は合計に残るためである。大量のファイルを移す正当な利用と区別できないので、制限しない。誰が送信したかは `created_by` で分かる。
- 消したファイルの旧版（7 日）と、中止と同時に届いた part（最長 7 日）は、テナントの合計に含まれない。
- 取得の回数と転送量に上限はない。100 MB を 1 万回取得すると約 110 USD かかる。T-45 で予算の通知に含める。

## 10. 後のタスクへの引き継ぎ

| タスク | 内容 |
|---|---|
| T-29、T-31、T-33 など | 2 章の手順で使う。用途を足すときは `filePurposes` に 1 行足す |
| T-33（ファイル共有） | 1 人の未添付は合計 20 GB まで。「送信、完了、添付」を 1 件ずつ進め、同時に始める数を絞る。失敗したときは、同じ file ID で part だけを送り直す |
| T-44 | API に `FILES_BUCKET` を、worker に `FILES_BUCKET` を渡す。`S3_PUBLIC_ENDPOINT_URL` は渡さない（起動しない） |
| T-45 | `storage.purge` が `dead_letter` に移ったら、ファイルが消えずに残っている。S3 の転送料に気づける通知も入れる |
| T-46 | 削除の取り消しは `status = 'available'` の行だけ。バックアップから戻した object は版の ID が変わるので、`files.version_id` も直す。添付しなかったファイルも複製すると、archive の最低保存期間（180 日）の分がかかる |
| T-52 | 8 章の表の項目を AWS で確かめる |
