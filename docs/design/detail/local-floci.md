# local 環境（Floci）の検証結果

- 検証日: 2026-12-26
- 対象: `floci/floci:2.7.0`（digest で固定）、AWS provider 6.75.0、terraform 1.14.6
- 環境: WSL2、8 CPU、メモリー 8 GB、Docker Engine 29.3.1
- 検証コード: [infra/spike](../../../infra/spike/README.md)（T-06 で正式な環境に置き換えて削除する）

候補の AWS サービスを Floci で実際に操作し、local で使える範囲を確認した。技術選定は行わず、基本設計（T-02）の入力とする。

## 1. この文書の読み方

| 判定 | 意味 |
|---|---|
| 使える | 確認した操作がすべて期待どおりに動いた |
| 制約つき | 動くが、AWS と違う挙動や、必要な設定がある |
| 使えない | 動かなかった |
| 未検証 | 試していない。使えるとは限らない |

- 特に断りがない記述は、検証コードを実行した結果である。Floci の公式 docs だけを根拠とする記述には「（docs）」と付けた。
- **認可の拒否を確認したのは、S3 の署名、匿名アクセス、bucket policy の Deny と、DB の user 権限だけである。** SQS、Secrets Manager、SSM、KMS などの IAM policy、queue policy、resource policy、key policy による拒否は未検証で、「使える」の判定に含めない。
- AWS の挙動は、実際の AWS では確認していない。AWS での確認は dev 環境（T-52）で行う。

## 2. 結論

| サービス | 判定 | 要点 |
|---|---|---|
| RDS（PostgreSQL、MySQL） | 使える | 1 インスタンスに複数の DB を置き、DB ごとの user で分離できる |
| S3 | 制約つき | 既定では認証も認可も働かない。設定すると、署名の検証、匿名アクセスの拒否、bucket policy の Deny は確かめられる。IAM policy による権限不足は確かめられない |
| SQS | 使える | FIFO、DLQ、redrive、long polling を含む |
| SES | 使える | 送信内容を API で確認でき、SMTP で外部にも転送できる |
| Cognito | 制約つき | ログインと再設定は動く。変更禁止の属性を利用者が書き換えられる |
| ECS（Fargate） | 使える | 実際のコンテナが動く |
| ELB v2（ALB） | 使える | path の振り分け、health check、HTTPS を含む |
| ECR | 制約つき | URI の形式を変える設定が必要 |
| CloudFront | 制約つき | 配信と署名は動く。Functions は動かず、キャッシュもない |
| Secrets Manager、SSM、KMS | 使える | rotation は未検証 |
| CloudWatch Logs、metrics、alarm | 使える | alarm の通知は未検証 |
| EventBridge Scheduler | 使える | SQS と ECS RunTask に届く。日本時間の cron も動く |
| ElastiCache（Valkey） | 制約つき | 再起動するとデータが消える |
| terraform | 使える | 34 資源の apply、再 plan（差分なし）、destroy が成功した |
| CloudFront Functions | 使えない | 登録はできるが実行されない |

### 技術選定（T-02）に影響すること

1. **DB 単位の分離は local で再現できる。** PostgreSQL と MySQL のどちらでも、1 インスタンスに 2 つの DB を置けた。PostgreSQL は、既定では他のテナントの DB にも接続できる（表は読めない）。DB を作るたびに `REVOKE CONNECT ... FROM PUBLIC` が必要である。
2. **接続数の上限が低い。** 同時に開けた接続は 100 前後で、DB の設定を上げても Floci の proxy で止まる可能性がある（3.1）。テナントごとに connection pool を持つ場合は、合計を抑える。
3. **S3 の認可は、local では一部しか確かめられない。** `FLOCI_SERVICES_S3_ENFORCE_AUTH=true` を必須とする。有効にしても、IAM policy や prefix でテナントを分ける設計は local で検証できていない。
4. **Cognito を使う場合、テナントの判定に custom 属性だけを使う設計は local で安全性を確かめられない。** Floci では利用者自身が書き換えられた。
5. **CloudFront に処理を持たせない。** Functions が動かないため、URL の書き換えや認証を CloudFront に置くと local で動かない。
6. **コンテナ実行は ECS と ALB の組み合わせで再現できる。** タスクには Floci の endpoint が環境変数で自動的に入る。
7. **メモリーには余裕がある。** RDS（PostgreSQL）、ECS 1 task、ALB、ElastiCache を同時に動かしても、コンテナの合計は約 180 MiB だった（5 章）。MySQL は 1 台で約 460 MiB を使う。

## 3. サービスごとの結果

### 構成

```mermaid
flowchart LR
    subgraph PC["開発用 PC（WSL2）"]
        CLI["aws / terraform / ブラウザー"]
        subgraph NET["Docker network"]
            F["Floci<br/>AWS API :4566<br/>RDS / ElastiCache の proxy<br/>ALB の listener"]
            DB[("RDS<br/>PostgreSQL / MySQL")]
            C[("ElastiCache<br/>Valkey")]
            T["ECS task"]
        end
        S["Docker socket"]
        V[("named volume")]
    end
    CLI -->|"127.0.0.1 だけに公開"| F
    F -->|"proxy"| DB
    F -->|"proxy"| C
    F -->|"ALB の転送"| T
    T -->|"S3、SQS、RDS など"| F
    F -->|"コンテナの作成と削除"| S
    F --- V
    DB --- V
```

RDS、ElastiCache、ALB への接続は、すべて Floci のコンテナを経由する。DB などのコンテナは host に port を公開しない。

### 3.1 RDS

PostgreSQL 17.4 と MySQL 8.4.4 で確認した。

| 項目 | PostgreSQL | MySQL |
|---|---|---|
| 指定した version が実際の server に反映される | はい | はい |
| 作成から接続できるまで（image は取得済み） | 約 6 秒 | 約 13 秒 |
| 2 つの DB と、DB ごとの user | 作成できた | 作成できた |
| 別の DB の表を読む、書き込む、消す | 拒否 | 拒否 |
| 別の DB に接続する | 既定では**できる**。`REVOKE CONNECT` の後は拒否 | 既定で拒否 |
| migration の適用と再適用 | 成功 | 成功 |
| `compose restart`、`down` → `up`、reboot の後 | データと port を維持。接続できるまで `restart` は約 11 秒、`up` は約 6 秒、reboot は約 2 秒 | データと port を維持。同じ順に約 12 秒、約 6 秒、約 5 秒 |
| snapshot の作成と復元 | 2 つの DB が両方とも戻る（復元は約 6 秒） | 同じ（約 14 秒） |
| `max_connections` | 100 | 151 |
| 同時に 110 接続したとき | 13 件が失敗 | 10 件が失敗 |
| コンテナのメモリー | 約 61 MiB | 約 461 MiB |

制約:

- MySQL の `max_connections` は 151 だが、100 を超える接続が失敗した。Floci の proxy の上限が既定で 100 のためと考えられ、`FLOCI_SERVICES_RDS_PROXY_MAX_CONNECTIONS` で変えられる（docs。変更した動作は未検証）。
- TLS は client と Floci の間だけで、Floci と DB の間は平文である。PostgreSQL は `GET /_floci/ca.pem` の CA を使った `sslmode=verify-full` で接続でき、host 名が違うと拒否された。MySQL の証明書の検証は未検証である。
- 返る endpoint の address は Floci コンテナの IP address である。host からは `127.0.0.1` と返った port で接続し、コンテナからは Floci のコンテナ名で接続する。
- MySQL は、状態が available になってから接続できるまで約 10 秒かかった。起動の待機は、状態ではなく実際の接続で判断する。
- PostgreSQL の `REVOKE CONNECT` は DB ごとに必要で、既定の `postgres` DB には各 user が接続できたままだった。そこから、**他のテナントの DB 名と user 名が見える**（`pg_database`、`pg_roles`）。DB 名と user 名にテナントの実名を使わない。
- `FLOCI_SERVICES_RDS_DEFAULT_POSTGRES_IMAGE` で image を固定すると、API は指定した version を返すが、実際の server は固定した image の version になる。digest での固定と version の指定は両立しない。
- 復元した snapshot は、別の port の新しいインスタンスになる。1 つのテナントだけを戻す方法は未検証である。
- master user は superuser ではなく、使える拡張に制限がある（docs）。

### 3.2 S3

動いたもの: 署名付き URL の PUT と GET、期限切れの拒否、multipart upload（署名付き URL での part の送信を含む）、SSE-S3 と SSE-KMS の指定、object tag、versioning（削除 marker からの復元、旧版への復元）、public access block、CORS、lifecycle の設定と取得（実行は未検証）。

認証と認可は、設定によって次のように変わる。

| 操作（すべて拒否されるべきもの） | 既定 | `FLOCI_AUTH_VALIDATE_SIGNATURES=true` | `FLOCI_SERVICES_S3_ENFORCE_AUTH=true` |
|---|---|---|---|
| 署名の改ざん、key や期限の書き換え、誤った secret | **通る** | 拒否 | 拒否 |
| 署名のない匿名アクセス | **通る** | **通る** | 拒否 |
| bucket policy の Deny（`Principal: "*"`） | **効かない** | 未検証 | 効く |
| policy を付けていない task role からのアクセス | 未検証 | 未検証 | **通る** |

- 無効化した KMS の鍵で暗号化した object も読み出せた。S3 の内容が実際に暗号化されているかは分からない。保存データの暗号化（NFR-1）は dev 環境で確認する。
- 署名付き URL の host は、URL を作った client の endpoint に従う。ブラウザーに渡す URL は、ブラウザーから届く endpoint で作る。

### 3.3 SQS

standard、FIFO（順序と重複排除）、可視性 timeout、DLQ への移動、元の queue への redrive、long polling が期待どおりに動いた。IAM policy と queue policy による拒否は未検証である。

### 3.4 SES

- v1 と v2 の API で送信でき、日本語の件名と本文が保たれた。
- 送った内容は `GET http://127.0.0.1:4566/_aws/ses` で JSON として読める。自動テストでの確認に使える。
- `FLOCI_SERVICES_SES_SMTP_HOST` と `FLOCI_SERVICES_SES_SMTP_PORT` を設定すると、SMTP サーバーに転送される。Mailpit v1.35.1 で受信を確認した。
- 検証していない送信元は拒否される。検証していない宛先は拒否されない。

### 3.5 Cognito

動いたもの: user の作成、password と SRP でのログイン、password 方針、refresh、global sign out、token の失効、group、JWKS による JWT の署名検証、password の再設定。再設定の確認コードは `GET /_aws/ses` で取得できた。

| 制約 | 影響と対応 |
|---|---|
| 変更禁止（`Mutable: false`）の custom 属性を、管理者も利用者自身も変更できた。client の `WriteAttributes` の制限も効かなかった | テナントの判定を custom 属性だけに頼らない。`sub` を key にしてサーバー側の DB で所属を引くなど、別の手段と組み合わせる |
| 無効化した user が、発行済みの token で refresh と `GetUser` を続けられた | 無効化と同時に `AdminUserGlobalSignOut` を呼ぶ。呼んだ後は両方とも拒否された。ただし、拒否するのは Cognito の API だけである。アプリが JWT の署名と期限だけを検証する場合、発行済みの token は期限まで通る（JWT の性質で、AWS でも同じ）。token の期限を短くするか、request ごとに DB で利用者の状態と所属を確認する |
| 20 回続けてログインに失敗してもロックされなかった | ロックの確認は local ではできない |
| SRP の応答に `Session` が必須で、`Session` を送らない library は失敗する（pycognito で発生） | library を選ぶときに Floci で確認する |

### 3.6 ECS、ELB v2、ECR

- nginx の Fargate service が ALB の target になり、約 8〜10 秒で healthy になった。host から ALB 経由で応答した。
- path による振り分け、health check、HTTPS listener（取り込んだ証明書）、desired count の変更が動いた。
- task を止めると約 3.5 秒で作り直された。task definition の更新では、入れ替え中の失敗は 0 回だった。
- 環境変数、Secrets Manager と SSM からの `secrets`、awslogs による CloudWatch Logs への出力が動いた。
- task には `AWS_ENDPOINT_URL=http://localhost.floci.io:4566` が自動で入り、S3 と SQS に届いた。アプリのコードに endpoint を書かずに済む（INF-7）。RDS にも接続できた。`floci.io` は第三者が管理する domain なので、T-06 でコンテナ名に変えられるかを確かめる。
- S3 の認可を有効にしても（3.2）、task は自動で入る認証情報だけで S3 に PUT と GET ができた。この認証情報は root 相当で、task role ではない。誤った secret と署名なしは拒否された。
- task role の認証情報も渡せる（`FLOCI_SERVICES_ECS_TASK_ROLE_CREDENTIALS_ENABLED=true` と `FLOCI_SERVICES_ECS_DOCKER_NETWORK` が必要）。ただし、policy を付けていない role でも S3 に PUT と GET ができた。**task role の権限不足は local では見つからない。** IAM の強制を有効にした場合は未検証である。
- PC で build した image は、push しなくても使える。
- ECR は、既定の URI では host 名を解決できず push に失敗した。`FLOCI_SERVICES_ECR_URI_STYLE=path` で push と pull が成功した。push した image を ECS task として実行できた。
- ALB の listener は Floci のコンテナで待ち受けるため、使う port を compose で公開する。
- 未検証: security group による通信の制限、health check に失敗した task の置き換え。

### 3.7 CloudFront

- S3 origin、path ごとの behavior、署名付き URL と cookie（期限切れと改ざんは拒否）が動いた。
- host からは、`127.0.0.1:4566` に `Host: {distribution ID}.cloudfront.localhost.floci.io` などを付けて到達する。ブラウザーでは未検証。
- ALB を origin にすると、既定では 502 になる。`FLOCI_SERVICES_CLOUDFRONT_ALLOWED_PRIVATE_ORIGIN_HOSTS` に ALB の DNS 名を指定すると動いた。DNS 名は作成時に決まるため、ALB を作ってから Floci を作り直す必要がある。
- キャッシュは働かない。TTL 内でも origin の新しい内容が返った。invalidation は `Completed` を返す。
- Functions は実行されない（検証と docs の両方で確認）。

### 3.8 Secrets Manager、SSM、KMS

- Secrets Manager: 作成、更新、以前の version の取得、削除予定の secret の拒否が動いた。rotation の実行は未検証。
- SSM: String、SecureString、path での取得が動いた。
- KMS: encrypt、decrypt、GenerateDataKey、encryption context の不一致と無効化した鍵の拒否が動いた。

### 3.9 CloudWatch、EventBridge Scheduler

- Logs: 書き込み、filter、Logs Insights、retention の設定が動いた。期限による削除は未検証。
- metrics と alarm: 値に応じて ALARM と OK に変わった。alarm からの通知は未検証。
- Scheduler: at、rate、cron（`Asia/Tokyo`）が SQS に届き、ECS RunTask も起動した。

### 3.10 ElastiCache

- Valkey 8.1 で SET と GET、TLS と AUTH token が動いた。token なし、誤った token、平文の接続は拒否された。
- Floci を再起動するとデータが消える。session などを置く場合、local では再起動のたびに失われる。
- 返る address は `localhost` なので、コンテナからは Floci のコンテナ名で接続する。

## 4. 起動、port、データの永続化

- 起動時間: 初回 約 4.0〜4.3 秒、2 回目以降 約 3.9 秒（`compose up` から API の応答まで）。
- API の port は変えられる。変えた場合は `FLOCI_BASE_URL` も合わせないと、SQS の QueueUrl などが 4566 のまま返る。
- RDS、ElastiCache、ALB の port も変えられる。複数の環境を並べるときに使える（同時起動は未検証）。

`FLOCI_STORAGE_MODE=hybrid` と named volume での結果:

| 対象 | `restart` | `down` → `up` | 強制終了（書き込みの 20 秒後） | 強制終了（書き込みの直後） |
|---|---|---|---|---|
| S3、SQS、Secrets Manager、SSM | 残る | 残る | 残る | **消える** |
| Cognito、KMS、Logs、Scheduler、SES の送信内容 | 残る | 残る | 残る | 未検証 |
| RDS | 残る | 残る | 残る | 未検証 |
| ECS service、ALB | 自動で復旧 | 自動で復旧 | 自動で復旧 | 未検証 |
| ElastiCache のデータ | **消える** | **消える** | **消える** | 未検証 |

`FLOCI_STORAGE_MODE=persistent` にすると、直後の強制終了でも S3、SQS、Secrets Manager、SSM が残った。

`docker compose down` では、ECR の registry コンテナと、VPC 用の Docker network、RDS の volume が残る。完全に消すには、Floci の label を条件にして削除する（`infra/spike/cleanup.sh`）。

Floci とは別の問題として、この PC では `docker run --rm` のコンテナが、処理を終えてもまれに終了しない。Floci を使わない単純な命令でも、200 回に 1 回起きた。原因は不明である。検証コードの RDS の項目もこれで中断することがあり、中断した項目は別の実行で成功を確認した。自動化するときは timeout と再試行を付ける。

## 5. メモリーと image の大きさ

| 状態 | Floci | 追加されたコンテナ |
|---|---|---|
| 待機 | 79〜113 MiB | - |
| RDS（PostgreSQL）1 台を追加 | 112 MiB | 42 MiB |
| ECS 1 task（nginx）と ALB を追加 | 116 MiB | 10 MiB |
| ElastiCache を追加 | 約 116 MiB | 8 MiB |

- すべての検証を通して、Floci の使用量は 182 MiB が最大の記録だった。
- アプリ自身のメモリーは含まない。負荷をかけた状態は未検証である。
- image: Floci 540 MB、PostgreSQL 398 MB、MySQL 1.07 GB、Valkey 165 MB、nginx 93 MB。

## 6. terraform

VPC、subnet、security group、S3、SQS、RDS、Cognito、Secrets Manager、SSM、KMS、IAM role、CloudWatch Logs、ECS、ALB、Scheduler、CloudFront、SES、ElastiCache の 34 資源で確認した。apply は約 88 秒、destroy は約 95 秒。

- S3 の資源には S3 Control の API も使われる。host 名の先頭にアカウント ID が付くため、endpoint が `127.0.0.1` だと名前を解決できない。S3 Control だけ `localhost.floci.io` を使う。これは公開 DNS で loopback を返す名前で、名前解決には internet 接続が必要である。
- `skip_requesting_account_id = true` にすると、SES の資源で ARN の形式のエラーになる。指定しない。
- VPC、security group は登録できるが、通信が制限されるかは未検証である。ネットワークの確認は dev 環境で行う。

## 7. 制約と代替手段

| 制約 | 代替手段 |
|---|---|
| S3 が既定で無防備 | `FLOCI_SERVICES_S3_ENFORCE_AUTH=true` にする。IAM policy による制限は dev 環境で確認する |
| Cognito の属性の変更禁止が効かない | テナントの所属をサーバー側の DB で判定し、書き換えを試みるテストを置く |
| Cognito のロックを確認できない | dev 環境で確認する |
| CloudFront の Functions とキャッシュがない | 処理はアプリか ALB に置く。キャッシュは dev 環境で確認する |
| CloudFront から ALB への接続に設定と作り直しが必要 | local では CloudFront を省き、ALB に直接つなぐ構成も選べる |
| ElastiCache のデータが消える | 消えてよいデータだけを置くか、DB に保存する |
| 強制終了で直前の書き込みが消える | `FLOCI_STORAGE_MODE=persistent` にする。書き込みの速さの差は未検証 |
| ECR の既定の URI に push できない | `FLOCI_SERVICES_ECR_URI_STYLE=path` にするか、build した image を直接使う |
| SQS、Secrets Manager、KMS などの認可が未検証 | テナントの分離をアプリ側でも判定し、IAM と各 policy は dev 環境で確認する |
| task role の権限不足が見つからない | dev 環境で確認する。`FLOCI_SERVICES_IAM_ENFORCEMENT_ENABLED=true` は未検証で、T-06 で試す価値がある |
| VPC の通信制限が未検証 | dev 環境で確認する |

## 8. セキュリティ

- **Docker socket を渡すコンテナは、PC の root と同じ権限を持つ。** Floci や、Floci の API に届く利用者は、任意のコンテナを起動して PC のファイルを読み書きできる可能性がある。次の対策を続ける。
  - 公式 image を version と digest で固定し、更新は内容を確認してから行う。検証では Floci、ElastiCache、ECR registry の image を固定した。RDS は version tag だけで（3.1）、Floci が build する補助 image も固定していない。
  - port は `127.0.0.1` だけに公開する。Floci の既定の認証は形だけで、届く相手は誰でも操作できる。
  - `127.0.0.1` に限っても、PC 上のすべてのプロセスと、同じ Docker network のコンテナ（ECS task を含む）からは届く。アプリに脆弱性があると、Floci を経由して Docker を操作される可能性がある。Windows 側からの到達と、ブラウザーで開いた悪意あるページからの操作（form の送信、DNS rebinding）を防げるかは未検証である。
  - 使わないときは停止する。CORS の許可（`FLOCI_SECURITY_EXTRA_CORS_ALLOWED_ORIGINS`）に広い origin を入れない。
  - 検証では、Floci が起動した RDS、ECS、ECR のコンテナの公開 port も、`127.0.0.1` か公開なしだけだった。
  - 信頼できない image を ECS task として動かさない。
- **実 AWS に接続しない。** 検証コードは、環境変数を空にし、`~/.aws` を読まず、endpoint が `127.0.0.1` で、アカウント ID が `000000000000` であることを確かめてから実行する。terraform の実行前には、`localhost.floci.io` が loopback を返すことも確かめ、違えば中断する。T-06 でもこの仕組みを引き継ぐ。
- **本物のデータや秘密情報を local に置かない。** Floci の volume と terraform の state には、秘密の値が保存される。
