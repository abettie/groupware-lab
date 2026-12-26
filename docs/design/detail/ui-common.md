# 詳細設計: 画面の共通部品

- 作成日: 2026-12-26（T-11）
- 位置づけ: 画面を作るすべてのタスクが読む。画面の規則は[画面と機能の一覧](../screens-and-features.md) 3〜4 章、エラーと日時の規則は [API と処理の規則](../api-conventions.md) 4〜5 章

## 1. 部品の選び方

`apps/web/src/shared/ui/index.ts` から import する。ここにない部品（`Button`、`TextInput`、`Select`、`Badge` など）は `@mantine/core` を直接使う。

| したいこと | 使うもの |
|---|---|
| 画面の見出しと操作のボタン | `Page` |
| API から取得した内容の表示（読み込み中、0 件、エラーを含む） | `QueryContent` |
| 一覧（PC は表、スマートフォンはカード） | `DataList` |
| 入力と送信 | `useAppForm` + `AppForm` |
| 日付、日時、年月の入力 | `DateField`、`DateTimeField`、`MonthField` |
| 入力や内容を重ねて表示 | `Dialog` |
| 削除など、取り消せない操作の確認 | `ConfirmDialog` |
| 利用者が書いた複数行の本文 | `PlainText` |
| 成功の通知 | `AppForm`、`ConfirmDialog` の `successMessage`。それ以外は `notifySuccess` |
| 日時の表示 | `packages/contract` の `formatDateTime`、`formatPeriod` など |
| 人の名前の表示 | `packages/contract` の `formatUserName`（無効なら「（無効）」が付く） |
| 幅による切り替え | まず CSS。DOM を変える必要があるときだけ `useIsMobile` |

次は lint で error になる: `features/` と `app/` での `@mantine/dates`、`@mantine/form`、`@mantine/notifications`、`dayjs`、`Modal`、`Drawer`、`MantineProvider` の直接の import。`dangerouslySetInnerHTML` などの HTML の描画は、すべての場所で error になる。

動く見本は、次のどちらかで見る。コードは `apps/web/src/app/gallery/` にある。

```bash
npm run dev:web                                # http://127.0.0.1:5173/gallery/
npm run gallery -w @groupware-lab/web          # build した見本を、本番と同じ CSP で表示する
```

見本は通常の build（`npm run build`）の入力に含まれず、本番には出ない。本番の code から見本を参照すると lint の error になる。

## 2. 機能の画面を足す

```mermaid
flowchart LR
    F["features/{機能}/index.ts<br/>FeatureDefinition"] -->|"1 行足す"| L["app/features.ts"]
    L --> A["app.tsx"]
    A -->|"menu"| AL["AppLayout"]
    A -->|"routes"| R["React Router"]
```

```tsx
// features/bbs/index.ts
import type { FeatureDefinition } from '../../shared/layout/types.ts';

export const bbs: FeatureDefinition = {
  menu: [{ section: 'communication', label: '掲示板', to: '/bbs' }],
  routes: [
    // lazy にして、開いたときに読み込む。path は先頭の / から書く
    {
      path: '/bbs',
      lazy: async () => ({ Component: (await import('./post-list-page.tsx')).PostListPage }),
    },
  ],
};
```

- `app/features.ts` の配列に `bbs` を足すと、メニューと route に入る。メニューの分類と順序は `shared/layout/types.ts` の `menuSections` で決まる。
- 通知と自分のメニューは、`app.tsx` から `AppLayout` の `notifications` と `userMenu` に渡す（T-10、T-20）。`shared` は `features` を参照できないためである。
- ログイン前の画面は `PublicLayout`、システム管理の画面は `AppLayout` の `variant="system"` を使う。
- 存在しない URL の表示と、描画中の例外の表示は `app.tsx` にあり、機能では作らない。

## 3. 一覧の画面

```tsx
export function PostListPage() {
  const query = useInfiniteQuery(postListQuery()); // key は [機能, 種類, 条件]
  return (
    <Page title="掲示板" actions={<Button component={Link} to="/bbs/new">投稿する</Button>}>
      <QueryContent
        query={query}
        empty={{
          when: (data) => data.pages.every((page) => page.items.length === 0),
          message: '投稿はまだありません。「投稿する」から始められます',
        }}
      >
        {(data) => (
          <DataList
            label="投稿の一覧"
            items={data.pages.flatMap((page) => page.items)}
            getKey={(post) => post.id}
            title={{
              header: '件名',
              cell: (post) => <Anchor component={Link} to={`/bbs/${post.id}`}>{post.title}</Anchor>,
            }}
            columns={[
              { key: 'author', header: '投稿者', cell: (post) => formatUserName(post.author) },
              { key: 'at', header: '日時', cell: (post) => formatDateTime(post.createdAt) },
            ]}
            more={query}
          />
        )}
      </QueryContent>
    </Page>
  );
}
```

- `QueryContent` の children は、データがあるときだけ呼ばれる。loading や error の分岐を画面に書かない。
- `title` は行を見分ける列で、カードの見出しになる。行の中の操作は `rowActions` に渡す。
- `more` は続きのある一覧（cursor）だけに渡す。全件を返す一覧では省く。
- 詳細の画面では `loading="detail"` を付ける。404 は「見つかりません」と表示され、再試行は出ない。
- API の応答が成功でないときは、`shared/api/error.ts` の `toApiError(res)` を throw する。ほかの例外にすると、エラーの文と問い合わせ番号を表示できない。

## 4. 入力の画面

```tsx
export function PostNewPage() {
  const navigate = useNavigate();
  const form = useAppForm({
    schema: CreatePostInput, // packages/contract の schema。画面と API で同じ規則になる
    initialValues: { title: '', body: '', pinned: false, closesAt: null },
  });
  return (
    <Page title="投稿する" backTo={{ to: '/bbs', label: '掲示板' }}>
      <AppForm
        form={form}
        submitLabel="投稿する"
        successMessage="投稿しました"
        onSubmit={(values) => createPost(values)} // values は検証と変換の後の値
        onSuccess={(post) => void navigate(`/bbs/${post.id}`)}
      >
        <TextInput label="件名" withAsterisk {...form.field('title')} />
        <Textarea label="本文" autosize minRows={5} {...form.field('body')} />
        <DateTimeField label="締め切り" clearable {...form.field('closesAt')} />
        <Checkbox label="先頭に固定する" {...form.checkbox('pinned')} />
      </AppForm>
    </Page>
  );
}
```

| 規則 | 理由 |
|---|---|
| 画面の移動は `onSuccess` で行う。`onSubmit` の中で移らない | 送信中は未保存とみなし、確認の dialog が出るため |
| 未入力は、文字の欄は `''`、日付と選択の欄は `null` を初期値にする | schema が `null` を許さなければ「入力してください」と表示される |
| `Checkbox` と `Switch` だけ `form.checkbox()` を使う | 値の渡し方が違うため |
| 必須の欄に `withAsterisk` を付ける | 必須かどうかの判定は schema が行い、印は自動では付かない |
| 機能ごとの code の文は `errorMessages` に渡す | `packages/contract/{機能}` の対応表をそのまま渡す |
| 項目をまたぐ検査（開始 < 終了）は、`refine` に日本語の文と `path` を付ける | 文がその欄の下に出る |

`AppForm` が行うこと: 項目の下へのエラーの表示と最初の誤りへの focus、API の `fields` の対応付け、二重送信の防止、失敗の表示、変更を残して離れるときの確認（画面の移動、戻る操作、tab を閉じる操作、`Dialog` を閉じる操作）。

編集の画面では、`QueryContent` の children の中に form の部品を分けて置き、取得した値を `initialValues` に渡す。`initialValues` は最初の 1 回だけ使われる。別の対象に切り替わる場合は、部品に `key={post.id}` を付ける。

## 5. dialog

```tsx
const [opened, setOpened] = useState(false);

<ConfirmDialog
  opened={opened}
  onClose={() => setOpened(false)}
  title="投稿を削除しますか"
  confirmLabel="削除する"
  tone="danger"
  successMessage="削除しました"
  onConfirm={() => deletePost(post.id)}
  onSuccess={() => void navigate('/bbs')}
>
  「{post.title}」とコメントを削除します。
</ConfirmDialog>
```

- `onConfirm` は Promise を返す。失敗は dialog の中に表示され、dialog は開いたままになる。
- 入力の dialog は、`Dialog` の中に `AppForm` を置く。`onCancel` と `onSuccess` で閉じる。スマートフォンでは全画面になる。
- `opened` を切り替えて使う。条件付きで描画すると、閉じた後に focus が元のボタンに戻らない。

## 6. 日時

値は API と同じ文字列で、`Date` を使わない。端末の timezone に関係なく、日本時間で表示、入力する。

| 部品 | 値 | 例 |
|---|---|---|
| `DateTimeField` | UTC の ISO 8601 か `null` | `2026-12-26T01:00:00.000Z` |
| `DateField` | 日付か `null` | `2026-12-26` |
| `MonthField` | 年月か `null` | `2026-12` |

- 日付と時刻の 2 つの欄に分かれる。日付を選ぶと、時刻は 0:00 から始まる。
- schema は `InstantString`、`DateString`、`MonthString` を使う。変換は `toJstDate`、`toJstTime`、`fromJst`、`toJstMonth` を使う（`packages/contract/src/common/datetime.ts`）。
- 期間は `formatPeriod(開始, 終了)`。終わりが翌日 0:00 のときは `22:00〜24:00` と表示する。

## 7. テスト

画面のテストは `shared/test/render.tsx` の `renderPage` を使う。Provider、router、幅の設定が済んだ状態で描画される。

```tsx
const { user, router } = renderPage(<PostListPage />, { viewport: 'mobile' });
await user.click(await screen.findByRole('link', { name: '件名' }));
expect(router.state.location.pathname).toBe('/bbs/1');
```

- `viewport` の既定は `desktop`（1280px）、`mobile` は 375px。途中の変更は `setViewport` を `act` の中で呼ぶ。
- console に error か warning が出たテストは失敗する。`act` や `key` の警告を残さないためである。
- jsdom は layout を計算しない。はみ出しや押す範囲は、ブラウザーで 375px と 1280px の幅にして確認する。

## 8. 部品が守っていること

| 項目 | 内容 |
|---|---|
| 色 | 文字は背景に対して 4.5:1 以上。明るい配色だけ |
| 大きさ | 押す範囲は 44px 以上（`shared/ui/theme.css`）。入力の文字は 16px 以上（iOS の自動の拡大を防ぐ） |
| keyboard | 「本文へ移動」の link、画面を移った後の本文への focus、dialog の focus の閉じ込めと復帰、Escape |
| 本文の link | `http` と `https` だけ。ID やパスワードを含む URL は link にしない。`rel="noopener noreferrer"` を付ける |
| エラーの文 | 例外の内容は表示しない。対応表にない code は「エラーが発生しました」とする |

### CSP

build した見本を Chromium で開き、`script-src 'self'; style-src 'self' 'unsafe-inline'` で違反がないことを確認した（2026-12-26）。

- `style-src` の `'unsafe-inline'` は必要である。外すと、Mantine が色や幅の変数を入れる `<style>` が止まる。nonce でも対応できるが、`index.html` を応答ごとに書き換える処理が増える。script の実行は許さないため、増える危険は小さいと判断した。
- `script-src` に `'unsafe-inline'` と `'unsafe-eval'` は要らない。Zod は object の schema を作るときに `new Function` を試すため、`shared/setup/zod.ts` で止めている。この file は `main.tsx` の最初に読み込む。

## 9. 後のタスクが行うこと

| 内容 | タスク |
|---|---|
| 401 のときのログイン画面への移動と、cache の消去（`createQueryClient` に足す）。移る前に、未保存の確認が出ないようにする | T-10 |
| `AppLayout` のテナント名（今は仮の文字）と `userMenu` | T-10 |
| CSP などの header の付与 | T-07 か、`platform/http` を作るタスク |
| 権限によるメニューの表示（`MenuItem` に権限名を足し、`app.tsx` で絞る） | T-12 |
| 添付の部品 | T-15 |
| 対象者を選ぶ部品 | T-18、T-19 |
| `AppLayout` の `notifications` | T-20 |
| 仮のホーム（`app/home.tsx`）の置き換え | T-41 |
