# AWS の DB、ファイル、メール、秘密情報

- 対象: T-43（Issue #24）。`infra/modules/{database,storage,mail,permissions}/` と `infra/envs/{dev,prod}/`
- 確認日: 2026-12-26。**AWS には接続しておらず、実際の apply は未実施である**
- 全体の構成、apply の手順、費用は [AWS の構成](aws-infrastructure.md)にある

## 1. 結論

| 論点 | 結論 |
|---|---|
| DB | RDS PostgreSQL 18。private subnet に置き、TLS だけを受け付ける |
| 暗号鍵 | AWS が管理する鍵を使う。自分で管理する鍵（1 つ月 1 USD）は作らない |
| 秘密情報 | terraform は値を作らず、読まない。master の password は RDS が、ほかは ops が AWS の中で作る |
| アプリの権限 | API、worker、ops ごとに IAM policy を分ける |
| S3 の権限をテナントごとに絞る案（STS） | **採用しない**（4 章） |
| メール | 所有するドメインの subdomain から送る。DNS の record は terraform の output に出す |
| prod の削除防止 | DB と bucket を消す、または作り直す plan を、plan の時点で失敗させる |

```mermaid
flowchart LR
    subgraph ROLE["ECS の task（role は T-44）"]
        API["API"]
        WK["worker"]
        OPS["ops"]
    end
    subgraph SSM["SSM Parameter Store"]
        PA["/groupware-lab/app/*"]
        PO["/groupware-lab/ops/*"]
    end
    SM["Secrets Manager<br/>DB の master"]
    S3[("S3<br/>tenants/*")]
    SES["SES"]
    DB[("RDS")]
    API & WK -->|"読む"| PA
    OPS -->|"読む、作る"| PA & PO
    API -->|"読む、書く"| S3
    WK -->|"消す（旧版は残る）"| S3
    WK -->|"no-reply から送る"| SES
    API & WK & OPS -->|"TLS"| DB
    DB -.->|"RDS が作り、<br/>7 日ごとに変える"| SM
```

## 2. DB

| 項目 | 設定 | 理由 |
|---|---|---|
| 公開 | private subnet、`publicly_accessible = false`、受信は API、worker、ops の 5432 だけ | 外から届く経路を作らない |
| version | `18` だけを指定し、minor は自動で更新する | 修正が日曜 3:00〜3:30 に入る。local は `18.7` に固定している |
| storage | gp3 20 GB。prod だけ 100 GB まで自動で広がる。**広がると縮められず**、戻すには別の DB への移行が要る | [AWS の構成](aws-infrastructure.md) 6 章 |
| 保存時の暗号化 | 有効（鍵は `aws/rds`）。snapshot と自動バックアップも暗号化される | NFR-1 |
| 通信の暗号化 | `rds.force_ssl = 1`。CA は `rds-ca-rsa2048-g1` に固定する | 接続する側は `verify-full` で検証する |
| 自動バックアップ | 2:00〜2:30（日本時間）。dev 1 日、prod 35 日 | C-4 の回答。NFR-6 の時間帯に収める |
| 変更の反映 | dev はすぐに、prod は日曜 3:00〜3:30 に反映する | prod を日中に止めない |
| Performance Insights、拡張モニタリング、IAM 認証 | 使わない | 小さいインスタンスではメモリーを圧迫する |

時刻は日本時間。AWS には UTC で渡す。

- prod で「反映待ち」の変更があると、日曜の時間帯が終わるまで `plan` に差分が残る。急ぐ場合は、時間帯を選んで `apply_immediately` を一時的に `true` にする。
- CA の証明書は、T-44 が `DB_CA` でコンテナに渡す。公開の file（`https://truststore.pki.rds.amazonaws.com/ap-northeast-1/ap-northeast-1-bundle.pem`）は 4.6 KB で、環境変数に入る。
- **自分で管理する鍵を使わない理由:** 同じアカウントの中では、IAM と security group で守る範囲が変わらない。snapshot を別のアカウントに複製する場合は自分の鍵が必要で、DB の作り直しになる。T-46 で別アカウントへの複製を選ぶ場合は、**prod を作る前に**変える。

### log

DB の log を CloudWatch Logs（`/aws/rds/instance/gwlab/postgresql`）に送る。インスタンスの中では 3 日で消え、侵入や障害の調査に足りないためである。保持は dev 14 日、prod 365 日。

| 残すもの | 残さないもの |
|---|---|
| 接続と切断（user、DB、接続元の address） | SQL の全文 |
| 認証の失敗、error の要約 | error の詳細（重複した行の値など）、失敗した SQL |

- error の詳細には、メールアドレスなどの行の値が入る。`log_error_verbosity = terse` と `log_min_error_statement = panic` で除く。失敗した SQL を除くのは、`ALTER ROLE … PASSWORD` の hash も残さないためである。
- error の要約に値が入ることはある（`invalid input syntax for type uuid: "…"` など）。運用者だけが読めるようにする（T-45）。
- 遅い SQL は記録しない。必要になったら `log_min_duration_statement` を一時的に変える。
- **費用:** 接続の log は 1 日 10 MB 程度（月 0.3 GB、0.23 USD）と見込む。概算の CloudWatch の量（dev 1 GB、prod 5 GB）に収まる。実際の量は T-52 で測る。

## 3. ファイルの bucket

名前は `gwlab-files-{環境}-{アカウント ID}`。S3 の名前は全世界で一意でなければならないためである。名前は署名付き URL で利用者に見え、アカウント ID も分かる。署名付き URL の access key からも分かる値で、これだけでは何も操作できないため、受け入れる。

| 項目 | 設定 |
|---|---|
| 公開 | public access block をすべて有効、ACL は無効 |
| 暗号化 | 保存時は SSE-S3、通信は TLS だけを許可 |
| 旧版の期限 | **7 日** |
| 途中で止まった分割送信 | 7 日で消す |
| 保存の種類 | Intelligent-Tiering。128 KB 未満のファイルは Standard のまま |
| CORS | 画面の origin からの `PUT` だけを許可（[ファイルの保存](file-storage.md) 7 章） |

```mermaid
flowchart LR
    A["利用者が削除"] -->|"30 日"| B["worker が削除<br/>（旧版になる）"] -->|"7 日"| C["旧版が消える"]
    B -.->|"誤りなら旧版から戻す"| D["復元"]
```

- 旧版を 7 日にした理由: 利用者の誤削除は 30 日の間に戻せる。旧版は worker の誤りに気づくための期間で、長くすると消したはずのファイルの保存料が続く。prod はバックアップの bucket にも残る（T-46）。
- 旧版の期限は、削除した後の後始末であり、保存期限による自動削除（NFR-9）ではない。使用中のファイルは消えない。
- 保存の種類の変更には、1,000 個ごとに 0.01 USD かかる（100 万個で 10 USD、1 回だけ）。**アプリは分割送信の開始で `INTELLIGENT_TIERING` を指定するので、この費用はかからない。** lifecycle は指定漏れの備えとして残す。

## 4. 秘密情報と権限

| 秘密情報 | 作る人 | 保存先 | 読める人 |
|---|---|---|---|
| DB の master の password | RDS（7 日ごとに自動で変わる） | Secrets Manager | 最初の `ops bootstrap` だけ。T-44 が専用の role を作る |
| ops 用の password | ops | SSM `/groupware-lab/ops/` | ops |
| 共通 DB 用、テナント用の password | ops | SSM `/groupware-lab/app/` | API、worker、ops |
| SES の DKIM の秘密鍵 | SES | SES の中 | 誰も読めない |

- 値は terraform の変数、code、state、output のどれにも入らない。秘密の値を state に入れる書き方（`random_password`、`aws_secretsmanager_secret_version` など）は、単体テストが失敗させる。
- SSM は無料の標準の種類で、`aws/ssm` の鍵で暗号化する。この鍵には個別の権限を設定できないので、**誰が読めるかは SSM の path の権限だけで決まる。**
- master の password は変わるので、環境変数の file などに写して使わない。

### IAM policy

`gwlab-api`、`gwlab-worker`、`gwlab-ops` を作る。T-44 が role に付ける。

| 対象 | API | worker | ops |
|---|---|---|---|
| SSM `/groupware-lab/app/*` | 読む | 読む | 読む、作る（上書きは不可） |
| SSM `/groupware-lab/ops/*` | - | - | 読む、作る（上書きは不可） |
| SSM `/gwlab/environment`（環境の印） | - | - | 変更と削除を明示的に拒否 |
| S3 `tenants/*` | 読む、新しく書く（上書きは不可）、分割送信の中止 | 消す、分割送信の中止 | - |
| SES | - | `no-reply@{ドメイン}` から送る | - |
| EventBridge（default の bus） | - | ops を起動する event だけを送る（`events:source` と `events:detail-type` で限る） | - |
| ECS の task の起動、role の引き渡し | - | - | - |
| S3 の一覧、旧版の削除、bucket の設定、Secrets Manager、DB の作成 | - | - | - |

- `/gwlab/` は terraform が使う印、`/groupware-lab/` はアプリの値で、path を分けている。
- SES の宛先を policy で絞らないのは、sandbox では確認済みの宛先に対する権限も必要になるためである。代わりに、送信元の address を条件で固定する。
- local だけは、Floci が resource と条件を評価できないので、`restrict_mail_sender = false` で resource を `*` にして条件を外す。dev と prod でこの変数を使うと、テストが失敗する。
- 同じ理由で、local だけは `restrict_multipart_upload = false` にし、分割送信の開始と part の条件（`s3:ObjectCreationOperation`）を外す。
- S3 への書き込みは、`If-None-Match` のない request を拒む。上書きされると、元の中身は旧版になり 7 日で消えるためである。分割送信では、最後の `CompleteMultipartUpload` に付ける。
- password を変える処理を作るときは、ops の上書きの拒否を見直す。
- **受け入れる危険:** API と worker は 1 つの process で全テナントを扱うため、乗っ取られると全テナントの DB の password とファイルに及ぶ。
- 必要な操作が増えたら、使う機能を作るタスクが `infra/modules/permissions` に足す。

### S3 の権限をテナントごとに絞る案（STS）

**採用しない。** テナントごとに一時的な認証情報を作り、`tenants/{tenant ID}/` だけを使えるようにする案を検討した。

| 起きること | STS で防げるか |
|---|---|
| key を作る部品の誤りで、別テナントの key を使う | 防げる |
| 認証や認可の誤りで、別テナントの `TenantContext` を作る | 防げない。認証情報も同じ値から作るため |
| API が乗っ取られる | 防げない。どのテナントの認証情報も作れるため |

防げるのは 1 つ目だけで、これは key を作る部品を 1 つに限ること（[ファイルの保存](file-storage.md)）で防ぐ。T-15 でテストし、T-50 でも確かめる。一方で、認証情報の更新、テナントごとの保持、期限切れの処理が増える。費用は変わらない。

次のどれかに当てはまったら見直す: key を作る部品が 2 つ以上になる、T-50 で取り違えが見つかる、テナントごとに分離の証明を求められる。

## 5. メール

`terraform.tfvars` の `domain` を、アプリの URL とメールの送信元の両方に使う。dev と prod では別の subdomain にする（例: `gw-dev.example.com` と `gw.example.com`）。

```mermaid
sequenceDiagram
    participant U as ユーザー
    participant T as terraform
    participant S as SES
    participant D as DNS
    U->>T: domain を書いて apply
    T->>S: ドメインを登録
    T-->>U: 必要な DNS の record（output）
    U->>D: record を登録
    S->>D: 確認（最大 72 時間）
    S-->>U: Verified
```

| record | 数 | 目的 |
|---|---|---|
| `{token}._domainkey.{ドメイン}` の CNAME | 3 | 所有の確認と、送信元の署名（DKIM） |
| `_dmarc.{ドメイン}` の TXT | 1 | なりすましのメールを、受信側で拒否させる（`p=reject`） |

- apply は DNS の登録を待たない。登録するまで、メールは送れない。
- 相手のメールサーバーが TLS に対応していない場合は送らない（`tls_policy = REQUIRE`）。再設定の URL などを平文で送らないためである。
- 届かなかった宛先と、苦情のあった宛先には、以後は送らない（suppression list）。
- 送信元の独自の MAIL FROM は設定しない。DMARC は DKIM だけで通り、DNS の作業を減らせるためである。
- DMARC の報告は受け取らない（受信用の address が必要なため）。
- 新しいアカウントは sandbox で、確認済みの宛先にしか送れない。prod は本番利用の申請が要る（U-6）。
- メールの受信はしない。`no-reply@` への返信は届かない。

## 6. prod の削除防止

`settings.tf` の `protect_data` 1 つで切り替える。

| 仕組み | dev | prod |
|---|---|---|
| DB と bucket を消す、または作り直す plan の失敗（terraform の `prevent_destroy`） | なし | **あり** |
| RDS の削除防止 | なし | **あり**。console や CLI からも消せない |
| 中身のある bucket の削除 | できる | できない |
| DB を消すときの最後の snapshot | 作らない | 作る |
| DB を消した後の自動バックアップ | 消す | 残す |

- RDS の削除防止だけでは、`terraform destroy` は途中まで進み、ほかの資源が先に消える。そのため、DB と bucket に依存する空の資源に `prevent_destroy` を付け、始める前に止める。
- `-target` で DB や bucket だけを指定しても止まる。`protect_data` を `false` にする変更も止まる。
- 本当に消すときは、`infra/modules/{database,storage}` の `prevent_destroy` を外す commit と、`protect_data = false` の apply を先に行う。最後の snapshot（`gwlab-final`）と自動バックアップは残り、1 GB あたり月 0.095 USD かかるので、不要になったら消す。
- **`main.tf` から module を消す変更と、`moved` を書かない module の改名は、plan の時点では止まらない**（terraform の仕様）。DB は RDS の削除防止で、bucket は中身があれば残るが、bucket の公開の防止などの設定は先に消えうる。module があることは単体テストで確かめる。
- 防げないもの: DB の識別子の変更（データは残るが、接続先の名前が変わって止まる）、管理者が console で削除防止を外す操作、`terraform state rm` の後の操作、object の削除。

## 7. 確認した結果

local の Floci に mail と permissions を一時的に足し、mock の `terraform test` と合わせて確かめた。

| 内容 | 結果 |
|---|---|
| local の `up` の後の plan | 差分がない |
| local の state の中の password | master と ops の値はどちらも入っていない。入っているのは secret の ARN だけ |
| API、worker、ops の role での S3 と SSM の許可と拒否 | 4 章の表のとおり。ops に `ssm:*` を足しても、環境の印は変えられない。既存の object と password の上書きは拒否される |
| prod と同じ削除防止を付けた destroy、DB の作り直し、bucket 名の変更、`protect_data` を `false` にする変更 | すべて plan の時点で失敗する |
| DB の識別子（`identifier`）の変更 | **plan は止まらない。** データを保ったままの改名になり、作り直しではないため |
| PostgreSQL 18 が log の設定値を受け付ける | 受け付ける |

Floci で確かめられなかったもの:

- `ses:FromAddress` の条件。Floci は評価できず、許可すべき送信も拒否する。
- 分割送信の開始の許可（`s3:ObjectCreationOperation` の条件）。Floci は開始を拒否する。最後の `CompleteMultipartUpload` は、`If-None-Match` があれば成功し、なければ拒否された。
- log の設定の効果。Floci は parameter group の値を PostgreSQL に反映しない。

### dev で確かめること（T-52）

| 内容 | 期待する結果 |
|---|---|
| internet と、許可していない task から DB の 5432 に接続する | 接続できない |
| TLS なしの接続、`verify-full` での接続 | 拒否される、成功する |
| RDS、snapshot、bucket の暗号化 | 有効 |
| parameter group の log の設定（`SHOW log_connections` など） | 2 章のとおり。`apply` が値を拒否した場合は、PostgreSQL 18 用の値に直す |
| 失敗する SQL を実行した後の CloudWatch の log | 行の値と SQL が出ない |
| log の 1 日の量 | 10 MB 程度 |
| バックアップの量（`TransactionLogsGeneration` と、請求の `ChargedBackupUsage` を数日見る） | 35 日分に換算して、prod の見込み（超過 20 GB）に収まる。更新がなくても増える transaction log の量が未確認のため、prod を作る前に測る |
| API、worker、ops の role での許可と拒否 | 4 章の表のとおり。分割送信が最後まで成功し、`If-None-Match` のない書き込みは拒否される |
| KMS の権限なしで SSM の SecureString を読む | 読める（`aws/ssm` の鍵は、SSM を使える人に許可されている） |
| SES の `Verified`、届いたメールの header | DKIM と DMARC が `pass` |
| 許可していない送信元からの送信 | 拒否される |
| 中身のある dev の bucket を含む destroy | 成功する |

## 8. 根拠

| 内容 | URL |
|---|---|
| RDS の PostgreSQL 18 の version と `log_connections` の値 | https://docs.aws.amazon.com/AmazonRDS/latest/PostgreSQLReleaseNotes/postgresql-versions.html |
| RDS の log の parameter と保持 | https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_LogAccess.Concepts.PostgreSQL.overview.parameter-groups.html |
| master の password の管理と、7 日ごとの変更 | https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-secrets-manager.html |
| SSM の暗号化と `aws/ssm` の鍵 | https://docs.aws.amazon.com/systems-manager/latest/userguide/secure-string-parameter-kms-encryption.html |
| Intelligent-Tiering への移行と 128 KB の条件 | https://docs.aws.amazon.com/AmazonS3/latest/userguide/lifecycle-transition-general-considerations.html |
| SES の送信元の条件 | https://docs.aws.amazon.com/ses/latest/dg/control-user-access.html |
| S3 の移行の料金（2026-12-01 公開） | `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonS3/current/ap-northeast-1/index.csv` |
