# 基本設計書

- 作成日: 2026-12-26
- 対象: 構成、技術選定、DB の分離方式（前半）。後半は、読む量を減らすため次の 4 つの文書に分けた
- 入力: [要求定義](../requirements.md)、[local 環境（Floci）](detail/local-floci.md)

version、料金、上限は 2026-12-26 に公式の情報で確認した。根拠は「[13. 根拠](#13-根拠)」にまとめ、本文では［番号］で示す。確認できなかったものは「未確認」と書く。

| 後半の文書 | 内容 | 機能タスクで読む範囲 |
|---|---|---|
| [データモデル](data-model.md) | table の配置、ER 図、命名、削除と保存、対象者の指定 | 2.3 の該当箇所、3〜5 章 |
| [認証・認可](auth-and-permissions.md) | ログイン、session、システム管理者、ロール、権限表、監査ログ、脅威 | 5〜7 章（認証のタスクは全体） |
| [API と処理の規則](api-conventions.md) | URL、エラー、日時、一覧、同時更新、必須のテスト | 全体 |
| [画面と機能の一覧](screens-and-features.md) | 画面と遷移、共通レイアウト、機能の名前と詳細設計書の対応 | 該当する行、3〜4 章 |

機能タスクは、この文書では 8〜10 章だけを読めばよい。基盤と AWS のタスクは、該当する章も読む。

## 1. 結論

| 論点 | 結論 | 主な理由 |
|---|---|---|
| DB の分離方式（TNT-0） | **1 つの DB インスタンスに、テナントごとの DB を置く方式を続ける** | 2 テナントの規模では不都合がなく、取り違えを DB の権限でも防げる（4 章） |
| アプリの形 | TypeScript の 1 つの image を、API、worker、ops の 3 つの役割で起動する | 型を画面から DB まで共有でき、build と deploy が 1 つで済む |
| 画面 | React の SPA。API と同じ origin から配信する | CORS が不要で、session の cookie が単純になる |
| DB | PostgreSQL 18 | 予約の重複を制約だけで防げる（3.2） |
| 認証 | Cognito を使わず、アプリで ID とパスワードを検証する。hash は既存の library に任せる | 無効化をすぐに効かせられ、local で全経路をテストできる（3.4） |
| 非同期処理 | SQS を使わず、テナントの DB の中に job を置く（pg-boss） | 業務データと同じ transaction で登録でき、テナントを取り違えない（6 章） |
| キャッシュ | 置かない | 200 ユーザーでは不要。分離の対象も減る |
| ファイル | S3 の 1 bucket をテナントごとの prefix で分ける | 署名付き URL で直接送受信し、アプリに大きいファイルを通さない（5.2） |
| AWS の構成 | CloudFront → 内部の ALB → ECS Fargate → RDS。NAT gateway は置かない | 常時かかる費用を抑え、入口を CloudFront だけにできる（7 章） |
| 月額の概算 | dev 約 67 USD、prod 約 116 USD（ファイルなし）〜約 182 USD（4 TB） | 7.4 |

要件の変更は必要ない。

## 2. システム構成

### 2.1 アプリの構成

```mermaid
flowchart LR
    B["ブラウザー<br/>（PC、スマートフォン）"]
    subgraph APP["アプリ（1 つの image）"]
        API["API<br/>+ 画面の静的ファイル"]
        W["worker<br/>非同期処理、定期処理"]
        O["ops<br/>migration、テナントの作成<br/>（実行時だけ起動）"]
    end
    subgraph DBI["PostgreSQL（1 インスタンス）"]
        C[("共通 DB<br/>テナントの一覧<br/>session")]
        A[("テナント A の DB<br/>業務データ、job、監査ログ")]
        BB[("テナント B の DB<br/>業務データ、job、監査ログ")]
    end
    S[("S3<br/>ファイル")]
    M["SES<br/>メール"]
    B -->|"HTTPS"| API
    B -->|"署名付き URL"| S
    API --> C & A & BB
    W --> C & A & BB
    API -->|"URL の発行、確認"| S
    W -->|"削除"| S
    W --> M
    O -->|"管理用の user"| DBI
```

| 役割 | すること | DB の権限 |
|---|---|---|
| API | 認証、認可、業務処理、静的ファイルの配信 | 共通 DB とテナント DB の行の読み書きだけ |
| worker | メール、通知、ファイルの後始末、定期処理 | 同上 |
| ops | migration、テナントの作成、個別の復元 | DB と user の作成、table の変更。常駐させず、外部からの通信も受けない |

### 2.2 AWS（dev / prod 共通）

dev と prod は別の AWS アカウントに、同じ module で作る。差は設定値だけにする（7.3）。詳細は [AWS の構成](detail/aws-infrastructure.md)と [AWS の DB、ファイル、メール、秘密情報](detail/aws-data.md)に書いた。region は東京（`ap-northeast-1`）とする。CloudFront 用の証明書など、AWS の仕様で必要なものだけを `us-east-1` に置く。

```mermaid
flowchart TB
    U["ブラウザー"]
    CF["CloudFront"]
    U -->|"HTTPS"| CF
    U -->|"HTTPS（署名付き URL）"| S3
    subgraph AWS["AWS アカウント（東京）"]
        subgraph VPC["VPC（2 AZ）"]
            subgraph PRI["private subnet"]
                ALB["内部 ALB"]
                RDS[("RDS PostgreSQL<br/>Single-AZ")]
            end
            subgraph PUB["public subnet（外からの受信は不可）"]
                API["Fargate: API"]
                WK["Fargate: worker"]
                OPS["Fargate: ops（実行時だけ）"]
            end
        end
        S3[("S3<br/>ファイル")]
        S3B[("S3<br/>バックアップ（prod）")]
        SSM["SSM Parameter Store<br/>Secrets Manager"]
        CW["CloudWatch Logs / alarm"]
        SES["SES"]
    end
    CF -->|"VPC origin"| ALB --> API
    API & WK & OPS --> RDS
    API & WK --> S3
    API & WK & OPS --> SSM & CW
    WK --> SES
    S3 -->|"replication"| S3B
```

- ALB は private subnet に置き、CloudFront の VPC origin からだけ受ける。public IP address を持つ入口は CloudFront だけになる。東京 region は対応しているが、AZ `apne1-az3` は対象外である［1］。
- ALB の受信は CloudFront の VPC origin 用の security group に、RDS の受信は 3 種類の task の security group に限る。
- ECS task は public subnet に置き、送信用の public IP address を付ける。NAT gateway（起動しているだけで月約 45 USD）を避けるためである。受信は ALB の security group からだけ許可し、worker と ops は受信を一切許可しない。送信は 443 と DB の port に絞る。443 の宛先は絞らないため、乗っ取られた場合のデータの持ち出しは防げない。
- S3 へは gateway endpoint（無料）を通す。

### 2.3 local（WSL2）

```mermaid
flowchart LR
    B["ブラウザー"]
    subgraph PC["開発用 PC（WSL2、8 GB）"]
        V["Vite<br/>画面の開発 server"]
        P["API / worker<br/>Node.js の process<br/>または Floci の ECS task"]
        F["gateway → Floci<br/>S3、SES、SSM など"]
        D[("PostgreSQL<br/>Floci の RDS")]
    end
    B --> V --> P
    P --> D & F
    B -->|"署名付き URL"| F
    F -->|"コンテナの作成"| D
```

- 普段の開発は、API と worker を Node.js の process として直接動かす。AWS と同じ image の確認は、Floci の ECS と ALB で行う（T-07）。CloudFront は local では省く。
- Floci と PostgreSQL の使用量は、検証では合計 200 MiB 未満だった。Node.js の process、型チェック、E2E 用のブラウザーを足しても、同時に全部を動かさなければ 8 GB に収まる見込みである（アプリの分は未計測）。MySQL、キャッシュ、queue のコンテナがない構成にした。

## 3. 技術選定

### 3.1 一覧

雛形に必要なものは T-04 で、残りは最初に使うタスクで導入し、exact version を lockfile で固定する。major が公開から 1 か月に満たないものは採用せず、直前の major を使う。公開から 3 日に満たない version は、改ざんに気付かれていない可能性があるため install しない（`.npmrc` の `min-release-age`）。そのため、導入する version は次の表より少し古いことがある。

| 分類 | 採用 | 2026-12-26 の version | 比較した候補と、選ばなかった理由 |
|---|---|---|---|
| 言語 | TypeScript（strict） | 6.0.3 | 7.1.2 が最新だが、typescript-eslint 8.77.0 の対応は 6.1 未満まで［2］。対応後に上げる。Java、PHP、Python は、画面と API で型を共有できない |
| 実行環境 | Node.js 24（LTS） | 24.24.0 | 26 も LTS だが、開発用 PC が 24 で、24 は 2028-04 まで保守される［3］ |
| server の実行 | Node.js の型の除去（type stripping） | Node.js に付属 | build と追加の道具（tsx、esbuild など）が要らず、error の行番号も元の file と一致する。enum など、型の除去だけで動かない構文は `erasableSyntaxOnly` で禁止する。Node.js は `node_modules` の中の型を除去しないため、image の中でも `packages/contract` は npm workspaces の symlink のまま配置する（T-07） |
| package 管理 | npm workspaces | Node.js に付属 | pnpm は依存の分離が厳密だが、追加の導入が必要。依存の境界は lint で守る |
| API | Hono | 4.13.28 | NestJS は機能が多く記述量も増える。Fastify は同等の候補だが、画面側の型付き client は別に用意する必要がある。Hono 5 は 2026-12-08 に出たばかりなので見送る。OpenAPI の文書は使う相手がいないため作らない |
| 入力の検証、API の型 | Zod | 4.6.7 | - |
| 画面 | React、Vite、React Router | 19.3.1、8.4.6、8.5.5 | Next.js は server が画面と API の 2 つに分かれ、認可の場所が増える。ログイン後の画面だけなので SSR の利点が小さい |
| 画面のデータ取得 | TanStack Query | 5.108.10 | - |
| UI 部品 | Mantine | 9.9.2 | MUI も同等だが、Mantine は日時入力、form、dialog、レスポンシブの枠が揃い、CSS に追加の runtime がない |
| DB | PostgreSQL | 18（RDS の最新は 18.7［4］） | 3.2 |
| ORM、migration | Drizzle ORM、drizzle-kit | 0.45.4、0.31.11 | 3.3 |
| DB driver | pg | 8.23.1 | - |
| 非同期処理 | pg-boss | 12.43.0 | 6 章 |
| パスワードの hash | `@node-rs/argon2` | 2.2.2 | 3.4 |
| ログ | pino | 10.4.0 | - |
| 単体・結合テスト | Vitest | 5.1.2 | Jest は TypeScript と ESM の設定が多い |
| E2E テスト | Playwright | 1.66.1 | スマートフォンの emulation と複数ブラウザーに対応する |
| 静的チェック | ESLint、typescript-eslint、Prettier、dependency-cruiser | 10.17.0、8.77.0、3.10.3、18.9.1 | Biome は速いが、型情報を使う検査（待ち忘れた Promise など）の実績が多い typescript-eslint を優先する。import の境界と循環は、1 つの設定で両方を検査できる dependency-cruiser で守る |
| terraform | terraform、AWS provider | 1.14.6、6.75.0 | T-01 で Floci との組み合わせを確認済み |

npm package の version は registry［5］で確認した。

### 3.2 DB エンジン

| 観点 | PostgreSQL | MySQL |
|---|---|---|
| 予約の重複防止（RSV-3） | 除外制約（`EXCLUDE`）で、時間帯の重なりを DB が拒否する | 同じ制約がなく、lock を自分で組む |
| テナント DB の分離 | DB と user の権限で分ける。接続の既定の許可を `REVOKE` で外す必要がある | 既定で拒否される |
| table 定義の変更 | transaction の中で戻せる | 途中で失敗すると一部だけ残る |
| local のメモリー（T-01） | 約 61 MiB | 約 461 MiB |
| 非同期処理の library | pg-boss などを使える | 別の queue が必要になる |

重複防止、migration の安全性、メモリーから PostgreSQL を選ぶ。MySQL の利点である「既定で拒否」は、テナントの作成を ops の 1 か所にまとめ、テストで確認して補う。

Aurora は選ばない。最小のインスタンスでも RDS より高く、この規模では性能の利点もない。RDS の PostgreSQL 18 の標準サポートは 2031-02-28 までである［4］。

T-01 の検証は 17.4 だったため、18.4 でも Floci で次のことを確認した（2026-12-26、使い捨ての script）。

- master user（superuser ではない）から管理用の user を作り、その user でテナント DB とアプリ用の user を作れた。
- `btree_gist` と除外制約が使え、同じ時間帯へ同時に 5 件登録すると 1 件だけが成功した。終了と開始が同時刻の予約は成功した。
- 別テナントの DB への接続、アプリ用の user による table の作成、監査ログの変更と削除は、すべて拒否された。

### 3.3 ORM

| 候補 | 評価 |
|---|---|
| **Drizzle** | table の定義がそのまま型になる。接続を引数で渡すので、テナントごとの切り替えが自然に書ける。migration は SQL で、除外制約や権限も書ける。1.0 は RC のため 0.45 を使う |
| Prisma | 実績は多いが、接続先が client の作成時に決まり、除外制約は型の外で管理する |
| Kysely | SQL に近く堅実だが、table の定義と型を別に管理する |

Drizzle 0.45 の migration は「最後に適用したものより新しい日時の file」だけを適用する。並行する branch を後から merge すると、**古い日時の migration が何も言わずに飛ばされる**（source で確認［6］）。次の規則で防ぐ。

- 後から merge する側は、`master` に rebase してから自分の migration を作り直す。除外制約とデータの変更は、生成される file と分けて書く。
- `meta/` の競合は手で直さず、自分の migration を消して生成し直す。手書きの SQL は `drizzle-kit generate --custom` で作る。
- CI の成功は、その時点の `master` に対するものである。merge の前に branch を最新にして CI を通し直す（GitHub の設定で必須にするのが確実）。
- Drizzle は、未適用の file をまとめて 1 つの transaction で実行する。同じ transaction で使えない変更を避けるため、種類や状態には PostgreSQL の enum を使わず、`text` と `CHECK` 制約を使う。
- CI で、日時の順序が正しいことと、「空の DB への全適用」と「`master` の状態からの追加適用」の結果が同じになることを確認する（T-05、T-08）。

### 3.4 認証

ID とパスワードの検証と session を、アプリの DB で管理する。

| 観点 | アプリで管理（採用） | Cognito |
|---|---|---|
| 無効化の反映（T-17） | request ごとに DB で確認し、すぐに効く | 発行済みの token は、アプリが署名と期限だけを見る場合、期限まで通る。防ぐには結局 DB の確認が必要になる |
| テナントの判定（TNT-3） | session に結び付いたテナントを使う | custom 属性は Floci で利用者が書き換えられた。DB の対応表が別に必要になる |
| local での確認 | すべての経路を自動テストできる | 属性の変更禁止とアカウントのロックを確認できない（T-01） |
| 個別の復元 | 利用者もテナントの DB と一緒に戻る | 利用者の情報が DB の外にあり、別に合わせる必要がある |
| 費用 | 0 | 0（月 1 万人まで無料［7］） |
| 自分で作る範囲 | 多い。連続失敗への対策、再設定、session の管理 | 少ない |

Cognito を使っても、テナントの所属、無効化、ロールの確認は DB で行う必要がある。二重に管理するより、1 か所にまとめる方が誤りが少ない。自分で作る範囲の危険は、次の規則で抑える。

- 暗号処理を自作しない。パスワードは Argon2id で hash にし、OWASP の推奨の下限（メモリー 19 MiB、2 回、並列 1［8］）以上にする。
- session と再設定の token は、Node.js の `crypto` で作る 256 bit の乱数とし、DB には SHA-256 の値だけを保存する。JWT は使わない。
- cookie は `HttpOnly`、`Secure`、`SameSite=Lax`、`__Host-` prefix を基本とし、変更する request では `Origin` も確認する。値は[認証・認可](auth-and-permissions.md) 3.1 で定める。
- 認証の処理を 1 つの directory に集め、T-10 と T-13 で OWASP ASVS の該当項目と照合する。

認証の library（Better Auth など）も検討した。table と API を library が決めるため、「request ごとに接続先の DB が変わる」「テナントごとに ID を持つ」「監査ログと同じ transaction で書く」に合わせるには迂回が多くなる。MFA や SSO が必要になったら、Cognito と合わせて再検討する。

## 4. DB の分離方式（D-1）

### 4.1 結論

**TNT-0 の「1 つの DB インスタンスに、テナントごとの DB」を続ける。** 不都合は、いずれも設計で対応できる。

| 方式 | 取り違えの防ぎやすさ | 個別の復元 | migration | テナントの増加 | この規模の費用 |
|---|---|---|---|---|---|
| **DB 単位（採用）** | 高い。別の user で、DB が接続を拒否する | しやすい。1 つの DB だけを書き出して戻せる | テナントの数だけ実行する | 接続数が先に上限になる | 同じ |
| schema 単位 | 中。`search_path` の設定漏れで取り違える | できる | テナントの数だけ実行する | DB 単位より有利 | 同じ |
| 行単位（RLS） | 中。policy か設定の漏れで全テナントが見える | 難しい | 1 回 | 最も有利 | 同じ |
| インスタンス単位 | 最も高い | 最もしやすい | テナントの数だけ実行する | 不利 | テナントの数に比例 |

### 4.2 不都合の評価

| 観点 | 影響 | 対応 |
|---|---|---|
| 接続数 | process とテナントの数の積で増える | 4.4 の上限に収める |
| migration | テナントの数だけ実行し、途中で失敗すると version が混ざる | ops が 1 テナントずつ、1 つの transaction で適用する。失敗したら止め、再実行で続きから進める。1 つ前の version のアプリでも動く変更に分ける。schema が古いテナントは、そのテナントだけ利用を止める |
| テナントの作成 | DB と user を作る強い権限が必要 | API と worker に持たせず、ops だけが持つ（4.5） |
| 共通 DB とテナント DB の整合 | 2 つの DB にまたがる transaction は使えない | 1 つの transaction が必要な整合は、テナント DB の中で閉じる。ユーザーと認証の情報はテナント DB に置き、共通 DB はテナントの一覧、session、システム管理の情報に限る（[データモデル](data-model.md) 2 章）。session の無効化は下の方法による |
| 性能 | 1 つのテナントの重い処理が他に影響する | 200 ユーザーでは問題にならない見込み。user ごとの接続数と、SQL の時間に上限を設ける |
| バックアップ | RDS の snapshot はインスタンス単位で、直接 1 テナントだけは戻せない | 別のインスタンスに復元し、該当の DB だけを `pg_dump` で移す（T-46 で手順にする） |
| 監視 | テナントごとの DB の状態を見る必要がある | migration の version と失敗した job の数を、テナントごとに metric にする（prod だけ） |

**session の無効化:** パスワードはテナント DB、session は共通 DB にあるため、片方の更新だけが失敗すると古い session が残る。これを防ぐため、テナント DB の `user_credentials` に、ユーザーごとの乱数 `session_stamp` を持たせる。session の作成時に、パスワードの hash と同時に読んだ値を写し、request ごとの確認で照合する。パスワードの変更や無効化では、同じ transaction で `session_stamp` を変えるだけで、すべての session がすぐに使えなくなる。共通 DB の session の行の削除は、後始末として行う。ログインでは、テナント DB に監査ログを commit してから session を作り、後者に失敗したらログインし直してもらう。

見直す目安は、テナントが 10 を超えるか、7.3 のインスタンスで接続数が足りなくなったときとする。その場合は、先に接続 pool の調整やインスタンスの変更を検討する。

### 4.3 テナントを取り違えない仕組み

1 つの対策が漏れても、次の層で止まるようにする。

```mermaid
sequenceDiagram
    participant B as ブラウザー
    participant M as 認証 middleware
    participant C as 共通 DB
    participant R as テナントの接続管理
    participant H as 機能の処理
    participant T as テナント DB
    B->>M: request（session の cookie）
    M->>C: token の hash で session を検索
    C-->>M: tenant ID、user ID
    Note over M: 見つからない、期限切れなら 401
    M->>R: tenant ID
    R->>C: テナントの状態を確認（停止中なら 401）
    R->>T: テナント専用の user で接続
    R->>T: DB 内の tenant ID を照合（新しい接続ごと）
    Note over R,T: 一致しなければ接続を破棄して失敗
    R-->>M: TenantContext
    M->>T: ユーザーの状態、session_stamp、ロールを確認
    M->>H: TenantContext と検証済みの入力
    H->>T: ctx.db だけを使う
```

| 層 | 対策 | 防げる誤り |
|---|---|---|
| 型 | `TenantContext` は接続管理だけが作れる型にし、機能の関数は必ず引数で受け取る。現在のテナントを表す global 変数や既定の接続は作らない | テナントを決めないまま DB を使う |
| lint | `pg`、接続管理の内部、S3 と SES の client の import を、共通部品の外では error にする | 共通部品の迂回 |
| 接続 | テナントごとに pool と user を分ける。1 つの接続を別のテナントに使い回さない | 接続の使い回しによる混入 |
| 照合 | 各テナント DB に自分の tenant ID を 1 行持たせ、新しい接続ごとに照合する | 接続先の設定の誤り、復元先の誤り |
| DB の権限 | 自分の DB 以外（他のテナント、共通 DB、`postgres`）への `CONNECT` を外す。共通 DB 用の user も、テナントの DB に接続できなくする。`template1` でも外せることを Floci で確認した（T-08） | テナント DB を使う処理の不具合や SQL injection による越境 |
| transaction | `tx` に tenant ID を結び付け、job の登録と監査ログで `ctx` と実行時に照合する。型で拒否できるのは、共通部品を通さない `tx` だけである。入れ子は禁止する | 別のテナントの `tx` を渡す |
| テスト | 2 テナントを並行して動かし、別テナントの ID の指定、書き込み、catalog の参照を試す（T-08） | 上の対策の漏れ |

実装と、機能を追加する手順は[テナントの分離](detail/tenant-isolation.md)にまとめた。

API の URL、body、header に tenant ID を含めない。含まれていても使わない。ログイン時だけは、利用者が入力したテナントの情報で DB を選ぶ。その DB でパスワードが一致した場合に限り session を作るため、入力だけでテナントが決まることはない（[認証・認可](auth-and-permissions.md) 2 章）。

残る危険:

- API と worker の process は、全テナントの接続情報と、bucket 全体への権限を持つ。process が乗っ取られた場合、この設計の分離では防げない。依存の更新、最小の権限、監視で可能性を下げる。
- 共通 DB を使う処理に SQL injection があると、session を偽造される可能性がある。共通 DB への問い合わせは `control/` と、`platform` のうち認証、接続管理、監査ログ、job に限り、lint で守る。

**接続情報の読み込み:** テナントの接続情報は最初に使うときに読み、pool と一緒に process 内に保持する。DB の認証に失敗したら読み直し、停止したテナントの pool は閉じる。テナントの追加や停止に、アプリの再起動は必要ない。

### 4.4 接続数

RDS の上限は「メモリー（byte）÷ 9,531,392」で決まる［9］。OS などの分が引かれるため、次の表の上限は控えめな見積もりで、正確な値は T-52 で確認する。Floci の proxy の上限は既定で 100 で、`FLOCI_SERVICES_RDS_PROXY_MAX_CONNECTIONS` で変えられる［10］（T-01 で推測した上限の正体）。

| 環境 | process | pool の最大 | 通常 | deploy 中（2 倍） | 上限の見積もり |
|---|---|---|---|---|---|
| local | API 1、worker 1 | 共通 2、ログイン 2、テナントごとに 4 | 22 | - | 100 |
| dev（1 GB） | API 1、worker 1 | 共通 2、ログイン 2、テナントごとに 4 | 22 | 44 | 約 80 |
| prod（2 GB） | API 2、worker 1 | 共通 3、ログイン 2、テナントごとに 6 | 49 | 98 | 約 180 |

ログインの pool は共通 DB に接続し、API だけが持つ（[認証](detail/auth.md) 5 章）。どれも 2 テナントの場合で、ops と調査用の接続（5 程度）が別に必要である。pg-boss の接続は pool の数に含める。pg-boss は独自の pool を作らず、テナントの pool を使う（[非同期処理とメール送信](detail/async-mail.md) 7 章）。使われない接続は閉じる。

### 4.5 DB の user とテナントの作成

| user | 使う場所 | 権限 |
|---|---|---|
| master | 最初の設定だけ | RDS が作る管理者。password は RDS と Secrets Manager に管理させる |
| 管理用 | ops | DB と user の作成、各 DB の所有者 |
| 共通 DB 用 | API、worker | 共通 DB の行の読み書き。範囲は table の区分による |
| テナント用（テナントごと） | API、worker | そのテナントの DB の行の読み書き。範囲は table の区分による |

- DB 名と user 名には、テナントの実名を使わず、内部で作る ID を使う。外部の入力から組み立てない。
- table の権限は migration の SQL に書かず、migration の後に ops がテナント用の user に直接与える。規則はコードの 1 か所に置く。区分は、業務データ（`DELETE` を許さない）、対応表、追加と参照だけの記録など 5 つとし、[データモデル](data-model.md) 3.3 で定める。すべての table に区分の指定を必須とし、指定がなければ ops と CI を失敗させる。付け直すときは、先に `REVOKE ALL` してから付与する。全テナント共通の role は使わない。`CONNECT` の取り消しが漏れたときに、他のテナントの table まで読めてしまうためである。
- ops は、作成、migration、個別の復元の最後に、権限を付け直し、他の user がその DB に接続できないことを検査する。検査に通らないテナントは「利用中」にしない。DB を作り直すと、接続の既定の許可が戻るためである。
- master 以外の password は SSM に置き、path を ops 用とアプリ用に分ける。API と worker の role からは ops 用を読めなくする。
- テナント用の password は ops が乱数で作り、SSM Parameter Store の SecureString に保存する。terraform では扱わず、state に残さない。IAM 認証は、DB に 300〜1000 MiB の追加のメモリーが必要なため［18］、小さいインスタンスでは採用しない。

```mermaid
stateDiagram-v2
    [*] --> 作成待ち: システム管理者が画面で登録
    作成待ち --> 利用中: ops が DB、user、初期データを作成
    作成待ち --> 作成待ち: 失敗したら再実行
    利用中 --> 停止中: 停止
    停止中 --> 利用中: 再開
```

画面からの登録は「作成待ち」を記録するだけにし、DB の作成は ops が行う。API や worker に ECS task を起動する権限を与えると、起動時の command と環境変数を差し替えて［11］、ops の強い権限を使えてしまう。そのため、起動する内容を固定した EventBridge の rule を使い、worker にはイベントを送る権限だけを与える案を第一候補とする。Floci での動作は未検証なので T-16 で確認し、動かない場合は運用者が ops を起動する。

「作成待ち」の行は API が書くため、ops は中身を信用しない。tenant ID の形式を検証し、SQL の識別子は必ず quote し、同時の実行は advisory lock で防ぐ。イベントの内容は command にも環境変数にも渡さない。

## 5. DB 以外の分離（D-2）

### 5.1 一覧

| 対象 | 分け方 | 取り違えを防ぐ方法 |
|---|---|---|
| ファイル | 1 bucket、`tenants/{tenant ID}/` の prefix | key は `TenantContext` を受け取る共通部品だけが、テナントと file ID から毎回作る。クライアントから受け取らず、DB にも保存しない |
| キャッシュ | 使わない | process 内に保存してよいのは、テナントと無関係な設定、テナントごとの接続（4.3）、接続元ごとのログインの制限（[認証](detail/auth.md) 5 章）だけ。session、権限、業務データは保存しない |
| 非同期処理 | テナントの DB の中に job を置く | job はその DB の接続からしか取り出せない。message に tenant ID を入れて信用する必要がない（6 章） |
| メール | テナントの worker の処理から送る | 宛先と内容は、`ctx.db` から読んだものだけを使う |
| 監査ログ | テナントの DB の table | 閲覧 API は自テナントの DB だけを読む。システム管理者の操作は共通 DB に記録する |
| アプリケーションログ | 全テナントで共通の log group に、tenant ID を付けて出す | テナントの利用者には検索機能を提供しない。運用者だけが閲覧する。`ctx.log` が tenant ID を自動で付ける |
| ブラウザー | API の応答は `Cache-Control: no-store` | CloudFront では、画面の静的ファイルだけをキャッシュする |

### 5.2 ファイル

```mermaid
sequenceDiagram
    participant B as ブラウザー
    participant A as API
    participant T as テナント DB
    participant S as S3
    B->>A: 送信の開始（名前、サイズ）
    A->>A: 権限と制限を確認
    A->>T: 「送信中」として記録
    A->>S: 分割送信を開始
    A-->>B: part ごとの署名付き URL（短い期限）
    B->>S: 直接送信
    B->>A: 完了の通知
    A->>S: 大きさを照合して完成させ、版の ID を取得
    A->>T: 版の ID を記録し「利用可」に変更
    B->>A: 取得の要求
    A->>T: 添付先を見る権限を確認
    A-->>B: 署名付き URL（短い期限）
    B->>S: 直接取得
```

- 小さいファイルも含めて、すべて分割送信にする。送信用の URL は期限内なら繰り返し使えるが、送れるのは part だけで、完成させる操作は API だけができる。そのため、照合の後に中身を差し替えられない。完成には `If-None-Match: *` を付けて上書きを拒否し［20］、取得用の URL は照合した版の ID に固定する。サイズも署名に含める。詳細は[ファイルの保存](detail/file-storage.md)に書いた。
- 添付を見る権限は、保存の共通部品では判定しない。掲示板、メッセージなどの各機能が自分の認可を終えてから、URL の発行を呼ぶ。ファイルの ID だけで取得できる共通の API は作らない。
- 途中で止まった送信は、24 時間後に worker が片付ける。worker が片付けられなかった分割送信も、lifecycle（7 日）で消える。
- bucket は公開せず、保存時の暗号化は SSE-S3（追加費用なし）とする。TLS でない通信は bucket policy で拒否する。
- S3 はアプリと別の origin なので、利用者の HTML や SVG はアプリの権限で動かない。取得は必ず `Content-Disposition: attachment` にする。
- テナントごとの bucket と KMS の鍵は採用しない。テナントの作成のたびに AWS の資源と権限が増え、アプリの権限は結局すべての bucket に及ぶためである。
- S3 の権限を prefix ごとに絞った一時的な認証情報（STS）を使えば、アプリの誤りをもう 1 層で防げる。認証情報の更新と保持の処理が増えるため、初期は採用しない（拒否されることは Floci でも確かめられる）。その間、ファイルの分離は key の共通部品に頼る。T-15 と T-50 でテストする。T-43 で再検討し、採用しないと決めた（理由と見直す条件は [AWS のデータの設計](detail/aws-data.md) 4 章）。

### 5.3 削除と長期保存（D-4）

要求定義の NFR-8、NFR-9 と、「利用者が削除したファイルの実体は 30 日後に消す」という回答（NFR-14）に従う。table と添付の扱いは[データモデル](data-model.md) 4 章で定める。

```mermaid
stateDiagram-v2
    [*] --> 利用可
    利用可 --> 削除済み: 利用者が削除（DB の記録は残す）
    削除済み --> 利用可: 30 日以内なら運用者が戻せる
    削除済み --> 実体を削除: 30 日後に worker が S3 の object を削除
    実体を削除 --> 完全に消滅: S3 の旧版（7 日）、バックアップの旧版（35 日）の期限
```

| データ | 保存先 | 費用を抑える方法 |
|---|---|---|
| ファイル | S3 Intelligent-Tiering | 使われないファイルは自動で安い層に移り、30 日で約 45%、90 日で約 80% 安くなる。取り出しの待ち時間と取り出し料はない［12］。非同期の archive 層は、すぐに開けなくなるため使わない |
| ファイルのバックアップ（prod） | 別の bucket に replication、Glacier Deep Archive | 1 GB あたり月 0.002 USD［13］。取り出しに 12 時間以上かかるが、元の bucket が壊れた場合の備えに限る。最低 180 日分が課金されるため、保持期間をそれより短くしても安くならない |
| 監査ログ、勤怠、業務データ | DB に残し続ける | 200 ユーザーで監査ログは年 1 GB 程度の見込み（1 人 1 日 50 件、1 件 300 byte と仮定）。DB の storage は 1 GB あたり月 0.138 USD なので、別の保存先に移す利点が小さい。100 GB を超えたら見直す |
| 停止したテナント | DB と S3 にそのまま残す | 詳細は[データモデル](data-model.md) 4.4（D-10） |

- worker には、旧版まで消す権限（`s3:DeleteObjectVersion`）を与えない。誤りや乗っ取りで消されても、旧版の期限までは戻せる。
- replication は、版を指定しない削除の marker だけを複製する設定にする［14］。バックアップ側の旧版の期限（35 日）は、RDS の自動バックアップの上限［15］に合わせた仮の値で、C-4 の回答に従って T-46 で決める。
- API と worker には、bucket の lifecycle と versioning を変える権限も与えない。バックアップは同じアカウントに置くため、管理者の権限が漏れた場合は守れない。別アカウントへの複製や Object Lock の要否は T-46 で判断する。
- 上の旧版の期限は、利用者が削除した後の後始末であり、NFR-9 が禁じる「保存期限による自動削除」には当たらない。

### 5.4 ログの扱い（D-8）

**アプリケーションログは、NFR-8 と NFR-9 の対象に含めない。** 障害の調査に使う技術的な記録で、業務の記録ではない。残すべき操作の記録（NFR-4）は、監査ログとして DB に残し続ける。

| 種類 | 保存先 | 期間 |
|---|---|---|
| 監査ログ | テナント DB（システム管理の操作は共通 DB） | 半永久。アプリ用の user は変更も削除もできない |
| アプリケーションログ | CloudWatch Logs（local は標準出力） | prod 1 年、dev 14 日 |
| 完了した job、期限切れの session | DB | library の既定の期間か、期限後に消す。業務の記録は業務の table に残す |

アプリケーションログには、パスワード、token、cookie、メールアドレス、本文、署名付き URL を出さない。pino の redact と共通の serializer で除く。DB の error は値を含むことがあるので、code と制約名だけを残す。再設定の token を URL の query に置かない（access log に残るため）。

## 6. 非同期処理

### 6.1 方式

pg-boss を使い、job をテナントの DB に保存する。worker はテナントごとに job を取り出す。

| 観点 | pg-boss（採用） | SQS |
|---|---|---|
| 登録の確実さ | 業務データと同じ transaction で登録できる。片方だけが残ることがない | DB への記録と送信がずれる。outbox を自分で作る必要がある |
| テナントの分離 | job がテナントの DB にあり、取り違えようがない | message の tenant ID を信用するか、照合する必要がある |
| 再試行、失敗の退避、定期実行 | ある。cron は日本時間で指定できる | 再試行と DLQ はある。定期実行は別のサービスが必要 |
| local | DB だけで動く | Floci が必要 |
| 規模の限界 | DB に負荷がかかる。テナントごとに定期的な問い合わせが必要 | ほぼない |

200 ユーザーの通知やメールの量では、規模の限界は問題にならない。SQS、EventBridge Scheduler を使わないため、AWS の資源と権限も減る。

```mermaid
sequenceDiagram
    participant H as API の処理
    participant T as テナント DB
    participant W as worker
    participant S as SES
    H->>T: transaction 開始
    H->>T: 業務データを保存
    H->>T: job を登録（ID だけを入れる）
    H->>T: commit
    W->>T: job を取り出す
    W->>T: 最新の状態と宛先を読む
    W->>S: 送信
    W->>T: 完了を記録
    Note over W,T: 失敗したら間隔を空けて再試行し、<br/>上限を超えたら失敗用の queue へ移す
```

PostgreSQL 18.4（Floci）で、次のことを確認した。

- table を作る権限のない user でも、ops が用意した pg-boss の schema を使って動いた（`migrate: false`）。
- transaction を取り消すと job も登録されなかった。テナント A の job はテナント B の worker に届かなかった。
- 再試行の上限を超えた job は、失敗用の queue に移った。cron に `Asia/Tokyo` を指定できた。

### 6.2 規則

書き方としくみは[非同期処理とメール送信](detail/async-mail.md)に書いた。

- job は、各機能の `job-types.ts` で名前と data の型を定義し、処理を `jobs.ts` に書く。登録ではその定義を渡す。文字列の名前を直接書かない。
- 通知は、各機能が `notify(ctx, tx, …)` を 1 回呼ぶ形にする。受信者と表示する内容は呼び出し側が渡し、受信者が見てよいものに限る。通知の機能はそれを table に保存し、job には通知の ID だけを入れる。画面内とメールの振り分けは、通知の機能の中に閉じ込める。
- job には ID だけを入れ、本文、メールアドレス、token を入れない。例外は、パスワードの再設定の申請に入れるログイン ID だけである（[認証・認可](auth-and-permissions.md) 3.3）。再設定メールの token は、worker が送信の直前に作り、hash を保存してから送る。再試行では作り直す。
- 同じ job が 2 回実行されることを前提に、処理を作る。DB だけを変える job は、変更と完了を同じ transaction で記録し、結果を 1 回分にする。メールは少なくとも 1 回送り、まれに 2 通届くことを許す。
- 失敗用の queue の件数と、最も古い未処理の job の経過時間を metric にし、prod で通知する。
- worker は共通 DB で「利用中」のテナントを定期的に確認し、停止したテナントの処理を止める。
- テナントをまたぐ処理（期限切れの session の削除など）は、共通 DB の job にする。
- pg-boss の table と queue は、ops が migration と同時に作る。

## 7. 環境と費用

### 7.1 環境差分の扱い（INF-7）

- 差分は環境変数だけで渡し、起動時に、役割ごとの schema（Zod）で検証する。不足や誤りがあれば起動しない。アプリのコードで環境名による分岐をしない（lint で `process.env` の参照を設定の file だけに限る）。
- AWS SDK の接続先は、SDK の標準の環境変数 `AWS_ENDPOINT_URL` で変える。ブラウザーに渡す署名付き URL 用の endpoint は、別の設定値にする（T-01 の制約）。
- 同じ image を dev と prod で使う。

### 7.2 通信の暗号化（NFR-1）

| 区間 | 方法 |
|---|---|
| ブラウザー → CloudFront、S3 | HTTPS だけを許可し、HTTP は転送か拒否にする |
| CloudFront → ALB | HTTPS。ALB に独自ドメインの証明書を付ける。所有するドメインの subdomain を使う（C-3 の回答） |
| ALB → API | HTTPS。container の起動時に OpenSSL で作る自己署名証明書を使う。ALB は証明書の発行元を検証しないので、暗号化が目的で、相手の確認は security group で補う |
| API、worker、ops → RDS | TLS を必須（`rds.force_ssl`）とし、RDS の CA で証明書と host 名を検証する |
| 各 task → AWS の API | HTTPS |
| local | PC の中の通信なので、ALB → API の TLS だけは設定値で切れるようにする。既定は有効とし、切る場合だけ明示する。DB は local でも `verify-full` で接続する |

保存データは、RDS と snapshot が AWS 管理の KMS の鍵、S3 が SSE-S3、SSM と Secrets Manager が KMS で暗号化する。

### 7.3 スペック

| 項目 | dev（最低スペック） | prod |
|---|---|---|
| RDS | `db.t4g.micro`（1 GB）、gp3 20 GB、Single-AZ | `db.t4g.small`（2 GB）、gp3 20 GB（自動拡張）、Single-AZ |
| 自動バックアップ | 1 日 | 35 日（C-4 の回答） |
| API（Fargate、ARM） | 0.25 vCPU、0.5 GB を 1 つ | 0.25 vCPU、1 GB を 2 つ（別の AZ） |
| worker（Fargate、ARM） | 0.25 vCPU、0.5 GB を 1 つ | 同じ |
| ファイルのバックアップ | なし | あり |
| ログ | 14 日 | 1 年 |
| 監視の通知 | 予算アラートだけ | alarm と予算アラート |
| 削除防止 | なし | DB と bucket で有効 |

**prod の API を 2 つにする理由:** 1 つに比べて月約 14 USD 増えるが、task の障害と入れ替えで止まらない。また、パスワードの hash は CPU を使うため、始業時にログインが集中しても、ほかの request への影響を抑えられる。数は変数で変えられるようにする。

**prod の RDS を Single-AZ にする理由:** 稼働率の数値目標がなく、夜間の停止も許される（NFR-5、NFR-6）。Multi-AZ は月 40 USD 程度の追加になる。host の障害では RDS が自動で復旧し、AZ の障害では snapshot から別の AZ に戻す。復旧時間は未確認で、T-53 の復元の検証で測る。変数 1 つで Multi-AZ に変えられるようにする。

障害時の動き（NFR-5）:

| 障害 | 復旧 |
|---|---|
| API、worker の停止 | health check で検知し、ECS が自動で作り直す |
| deploy した version の不具合 | ECS の deployment circuit breaker で戻す。DB は 1 つ前の version でも動く状態を保つ |
| DB の host の障害 | RDS が自動で復旧する。その間は利用できない |
| DB の破損、誤操作 | 自動バックアップから、別のインスタンスに戻す |
| ファイルの消失 | S3 の旧版、またはバックアップの bucket から戻す |

### 7.4 月額の概算

東京 region の公開料金（2026-12 時点）［13］で、730 時間、税抜き、無料枠は CloudFront と S3 の転送量だけを含めて計算した。

| 項目 | dev（USD） | prod（USD） | 計算 |
|---|---|---|---|
| RDS インスタンス | 18.25 | 36.50 | 0.025 / 0.05 × 730 |
| RDS storage、バックアップ | 2.76 | 4.66 | 20 GB × 0.138。prod は超過分 20 GB × 0.095 を足す |
| ALB | 18.32 | 18.32 | 0.0243 × 730 と、少量の LCU（0.1 × 0.008 × 730） |
| Fargate | 17.99 | 30.21 | vCPU 0.04045、メモリー 0.00442 |
| public IPv4 | 7.30 | 10.95 | 1 つ 0.005 × 730。task の数だけ |
| CloudWatch | 1.26 | 9.98 | dev: ログ 1 GB × 0.76 と、その他の予備 0.50。prod: ログ 5 GB × 0.76、保存 60 GB × 0.033、alarm 15 個 × 0.10、独自の metric 9 個 × 0.30 |
| Secrets Manager、SES など | 0.65 | 5.20 | secret 1 個、prod はメール 3 万通（SES の Essentials プラン。従量制に戻すと 1.80 下がる） |
| **小計（ファイルを除く）** | **約 67** | **約 116** | |
| S3（ファイル 4 TB） | - | 46.57 | 利用中 20%、30 日未使用 20%、90 日未使用 60%、100 万 object と仮定 |
| S3 のバックアップ | - | 8.19 | 4 TB × 0.002 |
| S3 からの転送 | - | 11.40 | 月 200 GB、無料の 100 GB を引く |
| **合計（4 TB）** | **約 67** | **約 182** | すべてのファイルを使い続ける場合は約 241 |

- 安い層への移動には 30〜90 日かかる。4 TB を一度に入れると、最初の 1 か月は約 241 USD で、約 182 USD に落ち着くのは 90 日より後になる。
- S3 の費用は object の数でも変わる。4 TB を最初に保存するとき、request 料が 1 回だけかかる。100 万個（平均約 4 MB）なら約 84 USD、1,000 万個（平均約 400 KB）なら約 840 USD。送信時に Intelligent-Tiering を指定しない場合は、100 万個ごとに 10 USD が加わる。1,000 万個の場合は、使用状況の監視料も月 2.5 USD から 25 USD に増える。小さい object をバックアップの archive に送らない案を T-46 で検討する。
- 4 TB をバックアップから取り出すと、取り出し料だけで一括（bulk）約 20 USD、標準約 90 USD かかる。取り出した分の一時的な保存と書き込みの料金は別にかかる。
- `db.t4g` は、CPU を使い続けると 1 vCPU 時間あたり 0.075 USD が加算される。通常は 0 の見込みだが、T-45 の alarm で CPU credit を監視する。
- 独自の metric は、分類の項目を tenant ID までに限る。Container Insights は使わない。
- 含めていないもの: ドメインと hosted zone（月 0.50 USD）、ECR（1 GB あたり月 0.10 USD。古い image を消す設定を入れる）、削除待ちのファイルの保存、WAF（使う場合は月 5 USD + rule ごとに 1 USD + request 料）、deploy 時の一時的な task、税。WAF の要否は T-44 で決める。
- T-42 で単価を確かめ直し、SES の新しい料金プランの分だけ prod が月 1.80 USD 増えた。state の bucket とネットワークの資源は、合わせて月 0.01 USD 未満である（[AWS の構成](detail/aws-infrastructure.md) 7 章）。

費用を抑えるために選んだこと:

| 選んだもの | 選ばなかったもの | 差 |
|---|---|---|
| public subnet と security group | NAT gateway、interface endpoint | endpoint は 1 つ月約 10 USD（1 AZ）で、5 種類以上必要。NAT gateway は 1 つ月約 45 USD（0.062 × 730）と処理量の料金 |
| キャッシュなし | ElastiCache | 常時の費用が 1 つ減る |
| pg-boss | SQS と EventBridge Scheduler | 金額の差は小さい。資源と権限が減る |
| SSM Parameter Store | Secrets Manager（テナントごと） | 1 個 0.40 USD |
| Single-AZ | Multi-AZ | 約 40 USD |

dev を使わない期間が長い場合は、ユーザーが `terraform destroy` で消すと、ほぼ 0 にできる（dev のデータは消える）。RDS の停止は 7 日で自動的に再開するので向かない。手順は [AWS の構成](detail/aws-infrastructure.md) 4 章にある。Fargate Spot も選べる。必須にはせず、設定値で切り替える（同 6 章）。Spot は中断されることがある［16］。

ファイルの取得を CloudFront 経由にすると、転送料（月 11.40 USD）は無料枠に収まる。署名の鍵の管理が増え、local と経路が変わるため、転送量が増えたら切り替えを検討する。

CloudFront の定額プランは、VPC origin に対応する Business が月 200 USD なので使わない［19］。

ALB を使わず、API Gateway の VPC link から接続すれば固定費を減らせる可能性がある。しかし local で確認しておらず、health check や入れ替えの動きも変わるため、T-01 で確認済みの ALB を選ぶ。

## 8. directory の構成

`docs/tasks.md` の仮の名前（`apps/`、`infra/`、`e2e/`、`scripts/`）を続け、`packages/` を加える。API、worker、ops は 1 つの package にする。

```text
apps/
  web/                      画面（React）
    src/
      features/{機能}/       画面、部品、API の呼び出し。route と menu の定義を持つ
      shared/               共通 UI（添付、日時入力など）、API client、レイアウト（詳細設計: detail/ui-common.md）
      app/                  機能の一覧、見本の画面（gallery/。本番の build には含めない）
  server/                   API、worker、ops（1 つの image）
    Dockerfile              画面の build 結果も含める
    src/
      entry/                api.ts、worker.ts、ops.ts（起動だけ）
      platform/             共通部品。外部の client はここだけが使う
        config/ clock/ secrets/ db/ tenant/ ops/ http/ auth/ authz/ audit/ jobs/ storage/ mail/ log/
      features/{機能}/       routes.ts、service.ts、policy.ts、repository.ts、schema.ts、jobs.ts、index.ts
      control/              共通 DB を使う処理（テナント管理など）
    migrations/
      control/              共通 DB
      tenant/               テナント DB
    test/                   DB を使うテスト、分離テストの共通部品
packages/
  contract/                 API の入出力（Zod）、権限と通知の種類。機能ごとに file を分ける
infra/
  modules/
  bootstrap/{dev,prod}/     state の bucket と環境の印（最初に作り、消さない）
  envs/{local,dev,prod}/
e2e/                        Playwright
scripts/
tools/lint/                 lint の規則と、規則が効くことのテスト
docs/
compose.yaml                Floci
```

依存の向き:

```mermaid
flowchart LR
    WEB["apps/web"] --> CON["packages/contract"]
    WEB -.->|"型だけ"| SRV
    subgraph SRV["apps/server"]
        E["entry"] --> F["features / control"] --> P["platform"]
    end
    F --> CON
    P --> CON
```

- 上の図にない directory を `src/` の直下に作らない。境界の検査を迂回できてしまうためである。画面全体の組み立ては `apps/web/src/app.tsx` か `app/`、画面のテスト補助は `shared/test/` に置く。
- `platform` の部品は、外からは `index.ts` だけを参照する。`platform/ops`（DB の作成と migration）は `entry/ops.ts` だけが使う。
- 環境変数から読んだ設定は `entry` だけが受け取り、`platform` の部品に引数で渡す。
- lint の規則は、file の中のコメント（`eslint-disable`）では外せない。例外は `tools/lint/` に path を指定して書く。
- `platform` は `features` を参照しない。機能どうしは、画面も server も、公開用の `index.ts` だけを通して参照する。`control` と `features` は互いに参照しない。循環も含めて lint で守る。
- ユーザー、ロール、session の table と読み書きの関数は `platform/auth` と `platform/authz` が持つ。ユーザー管理（T-17）とテナントの作成（T-16）は、その関数を使う。
- `schema.ts` に限り、外部キーのための機能間の参照を許す。循環の検査からも `schema.ts` を除く（設備の予約が予定を参照するため）。table は `index.ts` から公開しない。ほかの機能の table を直接問い合わせることは禁止する。
- 機能の参照は一方向にする: ポータル → 日程調整 → 予定 → 設備 → `directory`（組織とグループ）・通知 → `platform`。通知は業務機能を参照しない。ここにない機能（掲示板、メッセージなど）も、`directory` と通知だけを参照する。機能の名前は[画面と機能の一覧](screens-and-features.md) 5 章による。設備は予約者と時間帯だけを返し、予定の件名は出さない。
- ほかの機能から呼ばれる書き込みの関数は `(ctx, tx, input)` を受け取り、自分では transaction を始めない。予定と設備の同時予約（T-26）を 1 つの transaction にするためである。
- 機能ごとに file を分け、並行するタスクが同じ file を触る機会を減らす。共通の一覧（route、menu、権限、通知）への追加は 1 行で済むようにする。

## 9. AI が分担して実装するための規則

誤りが型、lint、テストのどれかで止まるようにする。

| 起きやすい誤り | 止める仕組み |
|---|---|
| 認証、認可の付け忘れ | API は共通の `defineRoute` で定義し、`access`（公開、ログイン済み、必要な権限、システム管理者）を必須の項目にする。省いた場合や、存在しない権限名を書いた場合は型の error になる。Hono に直接 route を足すと lint の error になる |
| 入力の検証漏れ | `defineRoute` に Zod の schema を必須にし、処理には検証済みの値だけを渡す。未知の項目は拒否する |
| 応答に余分な項目が混ざる | 応答も schema に通し、定義にない項目を落とす |
| テナントの取り違え | 4.3 の仕組み |
| 他人のデータへのアクセス | repository の関数は `ctx` を受け取る。機能ごとに「権限がない場合」のテストを必須にする |
| 監査ログの書き忘れ | `defineRoute` に `audit` を必ず書く（GET は任意）。書いた操作を記録しなければ 500 にする（[監査ログ](detail/audit-log.md) 2 章） |
| Promise の待ち忘れ | typescript-eslint の `no-floating-promises` |
| 環境による分岐 | 設定の file だけが環境変数を読む |

`access` の値で、API の処理が受け取る context の型が決まる。使えないものは型に現れない。

| context | 持つもの | 使う場所 |
|---|---|---|
| `PublicContext` | `now`、`log`、`request`（request ID と接続元） | ログイン、パスワードの再設定の申請。`platform/auth` の関数だけが、入力されたテナントの情報から `TenantContext` を作れる |
| `TenantContext` | テナント、`db`、`now`、`log`、`request` | worker の job |
| `UserContext` | `TenantContext` とユーザー | 通常の API |
| `ControlContext` | 共通 DB、`now`、`log`、`request` | 共通 DB の job |
| `SystemContext` | `ControlContext` とシステム管理者 | テナント管理（T-16） |

`access` が判定するのは、機能を使えるかどうかまでである。予定の公開範囲やフォルダの権限のような行ごとの可否は、各機能の `policy.ts` で定義し、service と repository が使う（[認証・認可](auth-and-permissions.md) 6.4）。

機能の処理の形（実際に動く書き方は[テナントの分離](detail/tenant-isolation.md) 2 章）:

```ts
// routes.ts: 入口の定義だけ
export const createEventRoute = defineRoute({
  method: 'post',
  path: '/api/events',
  access: { permission: 'schedule.use' },
  audit: 'none',
  request: { json: CreateEventInput },
  response: EventOutput,
  handler: (ctx, { json }) => createEvent(ctx, json),
});

// service.ts: 行ごとの認可と transaction
export async function createEvent(ctx: UserContext, input: CreateEventInput) {
  return ctx.db.transaction(async (tx) => {
    // 入力の ID はそのまま使わず、存在する有効なユーザーに展開する
    const attendeeIds = await resolveAudience(ctx, tx, input.attendees);
    const row = await insertEvent(ctx, tx, input, attendeeIds);
    await notify(ctx, tx, {
      type: 'event_invited',
      recipientIds: attendeeIds,
      title: row.title,
      targetType: 'event',
      targetId: row.id,
    });
    return toEventOutput(row); // 日時の変換はここで行う
  });
}

export async function updateEvent(ctx: UserContext, id: string, input: UpdateEventInput) {
  return ctx.db.transaction(async (tx) => {
    const row = await findVisibleEvent(ctx, tx, id); // visibleEvent(ctx) の条件つき
    if (!row) throw new AppError('not_found');
    if (!canEditEvent(ctx, row)) throw new AppError('forbidden');
    const updated = await updateEventRow(ctx, tx, id, input); // WHERE version = input.version
    if (!updated) throw new AppError('version_conflict');
    return toEventOutput(updated);
  });
}
```

`defineRoute` の定義から、画面で使う Hono の client（`hc`）の型を組み立てる。TypeScript 6.0.3、Hono 4.13.28、Zod 4.6.7 で小さな見本を作り、応答と入力の型が画面側に届くこと、`access` の省略、権限名の誤り、公開 API での `ctx.user` の使用が型の error になることを確認した。`method`、`path`、`access` を literal の型のまま返すことが条件なので、型のテスト（`define-route.test.ts`）で守る。

route が増えると型の計算が重くなるため、機能ごとに client を分ける［17］。画面から server を import できるのは型だけとし、lint で守る。

## 10. テストの方針

| 種類 | 道具 | 対象 | DB |
|---|---|---|---|
| 単体 | Vitest | 計算、判定、変換 | 使わない |
| 結合 | Vitest | API から DB まで。認可と分離のテストを含む | 本物の PostgreSQL。CI は service container、local は Floci の RDS |
| 画面 | Vitest、Testing Library | 部品の動作 | 使わない |
| E2E | Playwright | 主要な操作。PC とスマートフォンの幅 | local の全構成 |

機能タスクで必ず確認する項目は、[API と処理の規則](api-conventions.md) 11 章にまとめた。

CI の job の構成と失敗の条件は [CI の設計書](detail/ci.md) にまとめた。

DB を mock にしない。制約、権限、分離が結果に関わるためである。Floci で確認できないもの（security group、暗号化、CloudFront のキャッシュ）と、IAM の実際の判定は dev で確認する（T-52）。task role の権限の過不足は、IAM の強制を有効にした Floci でも一部を確かめられる（[local 環境](detail/local-floci.md) 4 章）。

## 11. セキュリティのまとめ

認証と認可の脅威は、[認証・認可](auth-and-permissions.md) 8 章に詳しく書いた。

| 脅威 | 対策 | 確認するタスク |
|---|---|---|
| テナント間の漏えい | 4.3、5.1 | T-08、T-50 |
| 認可の漏れ | 9 章の `defineRoute`、既定で拒否 | T-12、T-50 |
| パスワードの漏えい、総当たり、hash の計算による過負荷 | Argon2id、試行の回数と同時計算数の制限、入力の最大長 | T-10、T-13 |
| session の盗用 | 乱数の token、hash で保存、cookie の属性、即時の無効化 | T-10 |
| XSS、CSRF | React の escape、CSP、`SameSite` と `Origin` の確認 | T-10、T-11 |
| ALB への直接のアクセス | 内部 ALB、CloudFront の VPC origin | T-44、T-52 |
| 強い権限の悪用 | ops を分離し、API と worker には DB の作成と ECS の起動を許可しない。task ごとに IAM role を分ける。prod では ECS Exec を無効にする | T-16、T-44 |
| 秘密情報の混入 | SSM と Secrets Manager、CI での検出。値を terraform の変数と state に置かない | T-05、T-43 |
| 依存 package の改ざん | lockfile、install 時の script を既定で実行しない、脆弱性の検査 | T-04、T-05 |
| データの破壊 | 版の管理、別 bucket のバックアップ、版を消す権限を与えない | T-46 |

## 12. 残っている事項

| 内容 | 決める時期 |
|---|---|
| EventBridge の rule から ops を起動する方法が Floci で動くか | T-16 |
| 個別の復元で、job の再実行、古いパスワードと session の復活、監査ログの欠落を防ぐ手順。バックアップから戻したファイルの、版の ID の更新 | T-46 |
| 接続元の IP address は、`X-Forwarded-For` の右から 2 番目に決めた（[認証](detail/auth.md) 6 章）。実際の CloudFront と ALB での確認 | T-44、T-52 |
| 繰り返し予定の一部が、設備の予約と重複したときの動作（展開の上限と取消済みの扱いは[データモデル](data-model.md) 2.3 で決定） | T-26 |
| 削除の取り消しを運用者が行う手順 | T-46 |
| 無記名のアンケートで、DB の内部の情報（transaction の番号など）から回答者を推測できるか | T-37 |
| ALB から API への HTTPS（自己署名証明書）。Floci では動くことを確認した（T-07、[コンテナ](detail/container.md)）。AWS では未確認 | T-52 |
| RDS の実際の接続数の上限、復旧と復元にかかる時間 | T-52、T-53 |

## 13. 根拠

確認日はすべて 2026-12-26。

| No. | 内容 | URL |
|---|---|---|
| 1 | CloudFront の VPC origin の条件と対応 region | https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-vpc-origins.html |
| 2 | typescript-eslint が対応する TypeScript の範囲 | https://registry.npmjs.org/typescript-eslint |
| 3 | Node.js の保守期間 | https://endoflife.date/nodejs （公式ではない。公式の予定は https://github.com/nodejs/release ） |
| 4 | RDS for PostgreSQL の version とサポート期間 | https://docs.aws.amazon.com/AmazonRDS/latest/PostgreSQLReleaseNotes/postgresql-release-calendar.html |
| 5 | npm package の version と公開日 | `https://registry.npmjs.org/{package}` |
| 6 | Drizzle の migration の適用条件 | https://github.com/drizzle-team/drizzle-orm/blob/main/drizzle-orm/src/pg-core/dialect.ts |
| 7 | Cognito の無料枠 | 13 と同じ料金データ（`AmazonCognito`） |
| 8 | Argon2id の推奨値 | https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html |
| 9 | RDS の `max_connections` の計算式 | https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/CHAP_Limits.html |
| 10 | Floci の RDS の設定 | https://github.com/floci-io/floci/blob/main/docs/services/rds.md |
| 11 | ECS task の起動時に差し替えられる項目 | https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_ContainerOverride.html |
| 12 | S3 Intelligent-Tiering | https://docs.aws.amazon.com/AmazonS3/latest/userguide/intelligent-tiering-overview.html |
| 13 | 東京 region の料金（AWS Price List） | `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/{サービス}/current/ap-northeast-1/index.csv` 。CloudFront は https://aws.amazon.com/cloudfront/pricing/pay-as-you-go/ |
| 14 | S3 replication での削除の扱い | https://docs.aws.amazon.com/AmazonS3/latest/userguide/replication-what-is-isnot-replicated.html |
| 15 | RDS の自動バックアップの保持期間 | https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_WorkingWithAutomatedBackups.BackupRetention.html |
| 16 | Fargate Spot の中断 | https://docs.aws.amazon.com/AmazonECS/latest/developerguide/fargate-capacity-providers.html |
| 17 | Hono の client と型の計算 | https://hono.dev/docs/guides/rpc |
| 18 | RDS の IAM 認証の制限 | https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.IAMDBAuth.html |
| 19 | CloudFront の定額プラン | https://aws.amazon.com/cloudfront/pricing/ |
| 20 | S3 の条件付き書き込み | https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html |

pg-boss の機能は https://pgboss.io/ と、12.43.0 を実際に動かした結果で確認した。
