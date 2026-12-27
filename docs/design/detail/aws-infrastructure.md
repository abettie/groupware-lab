# AWS の構成

- 対象: T-42（Issue #22）。`infra/bootstrap/`、`infra/envs/{dev,prod}/`、`infra/modules/{state,network}/`
- 確認日: 2026-12-26。料金と AWS の仕様は公式の情報で確認した（8 章）。**AWS には接続しておらず、実際の apply は未実施である**

DB、ファイル、メール、秘密情報（T-43）は [AWS の DB、ファイル、メール、秘密情報](aws-data.md)に書いた。アプリ、監視、バックアップの資源は T-44〜T-46 が足す。

## 1. 全体の構成

dev と prod は別の AWS アカウントに作り、互いに通信も参照もしない。

```mermaid
flowchart TB
    subgraph PC["ユーザーの PC"]
        TF["terraform"]
    end
    subgraph DEV["dev のアカウント"]
        DB1["bootstrap<br/>state の bucket<br/>環境の印"]
        DE["envs/dev<br/>ネットワークなど"]
    end
    subgraph PROD["prod のアカウント"]
        PB["bootstrap<br/>state の bucket<br/>環境の印"]
        PE["envs/prod<br/>ネットワークなど"]
    end
    TF -->|"dev の profile"| DB1 & DE
    TF -->|"prod の profile"| PB & PE
    DE -.->|"state を保存<br/>印を確認"| DB1
    PE -.->|"state を保存<br/>印を確認"| PB
```

| directory | 内容 | state |
|---|---|---|
| `infra/bootstrap/{dev,prod}` | state の bucket と環境の印。最初に作り、消さない | 同じ bucket の `{環境}/bootstrap.tfstate` |
| `infra/envs/{dev,prod}` | そのほかのすべての資源 | `{環境}/main.tfstate` |
| `infra/modules/` | 両方の環境（一部は local も）で使う部品 | - |

bootstrap を分けるのは、dev の資源を `terraform destroy` で消しても、state の bucket を残すためである。

**dev と prod の差は、`settings.tf`（設定値）と `backend.tf`（state の key）だけに書く。** ほかの file は同じ内容にし、違うと単体テストが失敗する。

## 2. ネットワーク

```mermaid
flowchart TB
    CF["CloudFront"]
    NET["AWS の API（443）"]
    subgraph VPC["VPC（/16）"]
        IGW["internet gateway"]
        EP["S3 の gateway endpoint"]
        subgraph PUB["public subnet × 2 AZ"]
            API["API"]
            WK["worker、ops"]
        end
        subgraph PRI["private subnet × 2 AZ（internet への経路なし）"]
            ALB["内部 ALB"]
            DB[("RDS")]
        end
    end
    CF -->|"VPC origin（T-44）"| ALB -->|"3000"| API
    API & WK -->|"5432"| DB
    API & WK -->|"443"| IGW --> NET
    API & WK --> EP
```

| 項目 | dev | prod |
|---|---|---|
| VPC | `10.10.0.0/16` | `10.20.0.0/16` |
| public subnet | `10.10.0.0/24`、`10.10.1.0/24` | `10.20.0.0/24`、`10.20.1.0/24` |
| private subnet | `10.10.10.0/24`、`10.10.11.0/24` | `10.20.10.0/24`、`10.20.11.0/24` |
| AZ | `apne1-az1`、`apne1-az4` | 同じ |

- AZ は、アカウントごとに指す場所が変わる名前（`ap-northeast-1a`）ではなく、ID で指定する。`apne1-az3` は CloudFront の VPC origin の対象外なので、指定すると失敗する［1］。
- subnet は public IP address を自動では付けない。必要な ECS の task だけに、service の設定で付ける。
- ALB が使うのは VPC origin だけだが、VPC に internet gateway があることが条件である［1］。

### security group

ほかの group からの通信だけを許可し、受信に IP address の範囲は使わない。

| group | 受信 | 送信 |
|---|---|---|
| `alb` | **なし**（T-44 が CloudFront の VPC origin の group を許可する） | `api` の 3000 |
| `api` | `alb` から 3000 | `db` の 5432、全宛先の 443 |
| `worker`、`ops` | なし | `db` の 5432、全宛先の 443 |
| `db` | `api`、`worker`、`ops` から 5432 | なし |
| default | なし | なし |

全宛先の 443 は AWS の API を呼ぶために必要である。乗っ取られた場合のデータの持ち出しは防げない（[基本設計書](../basic-design.md) 2.2）。

### S3 の gateway endpoint

endpoint を通る通信は、次の 2 つだけを許可する。

1. 自分のアカウントの bucket。別のアカウントの bucket への持ち出しを、この経路では防ぐ。
2. ECR が image の layer を置く AWS の bucket（読み取りだけ）。許可しないと、ECS が image を取得できない［2］。

### 作らないもの

| 対象 | 理由 |
|---|---|
| NAT gateway、interface endpoint | 費用（基本設計書 7.4） |
| VPC flow log | 取り込みに 1 GB あたり 0.76 USD かかる。入口は CloudFront だけで、DB の接続と API の操作は別のログに残る。侵入の調査に必要になったら足す（T-45 で再度判断） |
| IPv6 | 要件がない |

## 3. 違うアカウントへの apply を防ぐ仕組み

```mermaid
flowchart TD
    A["terraform plan / apply"] --> B{"account_id は<br/>12 桁の数字か"}
    B -->|"未設定、誤り"| X["止まる"]
    B -->|はい| C{"認証情報のアカウントは<br/>account_id と同じか"}
    C -->|いいえ| X
    C -->|はい| D{"アカウントにある環境の印は<br/>dev / prod の directory と同じか"}
    D -->|"違う、印がない"| X
    D -->|はい| R["実行"]
```

| 仕組み | 防ぐ誤り |
|---|---|
| `account_id` に既定値を置かず、形式を検査する | 値の未設定。空の一覧で `allowed_account_ids` が素通りすることを防ぐ |
| provider の `allowed_account_ids` | 別の profile の認証情報で実行した場合。apply の直前にも確認される |
| backend の `allowed_account_ids`（`backend.hcl`） | 別のアカウントの認証情報で state を読む場合 |
| SSM parameter `/gwlab/environment`（環境の印） | dev の値と認証情報を、prod の directory で使った場合 |
| state の key に環境名を入れる | `backend.hcl` を取り違えた場合。別の環境の state を自分のものとして扱わない |

- 印は bootstrap が作る。印があるアカウントを別の環境として bootstrap すると、bucket を作る前に失敗する。dev と prod を同じアカウントに作ることもできない。
- **防げないもの:** bootstrap で最初に `account_id` と profile を両方とも取り違えた場合。まだ印がないので、4 章の手順 2 で目で確かめる。
- `-target` を付けても検査が外れないように、すべての module を印に依存させる（`depends_on`。ないと単体テストが失敗する）。
- **destroy では印を検査しない。** `account_id` と state の分離だけが働く。正しい認証情報で prod を destroy する操作は、prod の削除防止（T-43、T-44）で止める（[データの設計](aws-data.md) 6 章）。
- 印を読む権限だけでは、書き換えはできない。印と `providers.tf` を変えられる人（管理者）の操作は防げない。

### 確認した結果

local の Floci に、同じ code を一時的に向けて確かめた（endpoint の指定だけを足し、HTTP のため TLS を強制する policy は外した。AZ は Floci にない `apne1-az4` を `apne1-az2` に変えた）。

| 操作 | 結果 |
|---|---|
| `account_id` を渡さない、空にする | 値を求める error、形式の error で止まる |
| 認証情報と違う `account_id` | `AWS account ID not allowed` で止まる |
| `backend.hcl` の `allowed_account_ids` が違う | `init` が止まる |
| dev の印があるアカウントに prod の bootstrap | 印の作成で失敗し、prod の bucket は作られない |
| `envs/prod` に dev の `terraform.tfvars` と `backend.hcl` を置いて plan | 「この AWS アカウントは prod 用ではない」で止まる。dev の state は読まない |
| 同上で `-target=module.network` を付ける | 同じ error で止まる |
| bootstrap の destroy | `prevent_destroy` で止まる |
| 4 章の手順 2、3（state の移行を含む） | 成功し、その後の plan に差分がない |
| apply が途中で失敗した後のやり直し | 残りの資源だけが作成の対象になる |
| state の lock | 実行中の plan は `Error acquiring the state lock` で止まる |
| 別の PC を想定し、`backend.hcl` から init | 差分がない |
| 手元の state を失った想定で、印と bucket を import する | 差分がない |
| AZ を 1 つ足す（plan だけ） | 4 つの追加だけで、既存の subnet は変わらない |
| `envs/dev` の destroy | 31 個の資源がすべて消える |

## 4. 初めて作る手順

**この章の command はユーザーが実行する。** dev の例を示す。prod では `dev` を `prod` に読み替え、dev の確認（T-52）が終わってから行う。

### 準備

1. dev 用と prod 用の AWS アカウントを作り、root user に MFA を設定する。root user は普段の操作に使わない。
2. 操作用の認証情報を用意する。長期の access key を置かない IAM Identity Center（`aws configure sso`）を推奨する。初回の構築には管理者の権限が必要である。
3. dev と prod で別の profile を作る。profile 名は commit しない。
4. terraform 1.14 以上と AWS CLI v2 を使う。

以降は、dev 用に 1 つの shell を開いて続ける。

```bash
cd <repository>/infra/bootstrap/dev
export AWS_PROFILE=<dev の profile>
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_ENDPOINT_URL
aws sso login                    # IAM Identity Center を使う場合
aws sts get-caller-identity      # Account が dev のアカウントであることを目で確かめる
```

### 手順 1: 変数を書く

```bash
cp terraform.tfvars.example terraform.tfvars
```

`terraform.tfvars` の `account_id` に dev のアカウント ID を書く。**`get-caller-identity` の結果を写さず、アカウントの一覧など別の画面で確かめた値を書く。** この file は git の対象外である。

### 手順 2: state の bucket を作る（bootstrap）

bucket がまだないので、state を一時的に手元に置いて作り、その後で bucket に移す。

```bash
printf 'terraform {\n  backend "local" {}\n}\n' > backend_override.tf
terraform init
terraform plan -out=bootstrap.tfplan    # bucket 名に含まれる環境名とアカウント ID を確かめる
terraform apply bootstrap.tfplan
```

**`Apply complete!` を確かめてから**、state を bucket に移す。

```bash
terraform output -raw backend_config > backend.hcl
rm backend_override.tf
terraform init -migrate-state -backend-config=backend.hcl    # yes と答える
```

移した先の state に中身があり、差分がないことを確かめてから、手元の state を消す。確認に失敗すると消えない。

```bash
terraform state list | grep -q 'module.state.aws_s3_bucket.this' \
  && terraform plan -detailed-exitcode \
  && rm -f terraform.tfstate terraform.tfstate.backup bootstrap.tfplan
```

### 手順 3: 環境を作る

```bash
cd ../../envs/dev
cp ../../bootstrap/dev/terraform.tfvars ../../bootstrap/dev/backend.hcl .
# terraform.tfvars に domain を書き足す（形式は terraform.tfvars.example）
terraform init -backend-config=backend.hcl
terraform plan -out=main.tfplan
terraform apply main.tfplan
rm main.tfplan
terraform plan                          # No changes になる
terraform output mail_dns_records       # この record を DNS に登録する
```

- `domain` は、所有するドメインの subdomain にする。dev と prod で別の名前にする。
- DNS に登録するまで、メールは送れない（[データの設計](aws-data.md) 5 章）。

- `terraform apply` は、必ず保存した plan を渡して実行する。確認した内容だけを反映するためである。
- plan の file と state には、資源の ID などが入る。共有や commit をしない。出力を Issue や AI との会話に貼るときは、アカウント ID を伏せる（会話は `docs/prompts.md` に記録され、公開される）。
- 2 回目からは、`plan -out` と `apply` だけでよい。

### apply の順序

T-43 以降の資源も、同じ `infra/envs/dev` の 1 回の apply で作る。順序は terraform が依存関係から決める。image の push のように terraform の外の作業が途中に必要な場合は、そのタスクがこの表を更新する。

| 順 | 対象 | 条件 |
|---|---|---|
| 1 | `infra/bootstrap/dev` | アカウントがある |
| 2 | `infra/envs/dev` | 1 が終わっている |
| 3 | dev の確認（T-52） | - |
| 4 | `infra/bootstrap/prod`、`infra/envs/prod` | 3 が終わっている |

### 途中で失敗した場合

| 状況 | 対応 |
|---|---|
| apply が途中で失敗した | 作れた資源は state に残る。原因を直し、`plan -out` からやり直す。手で資源を消さない |
| 手順 2 の apply が失敗した | `backend_override.tf` と `terraform.tfstate` を残したまま、`plan -out` からやり直す |
| `ParameterAlreadyExists` | 印があるアカウントに bootstrap しようとしている。profile と directory を確かめる。同じ環境を以前に作っていた場合は、`backend.hcl` を書いて `terraform init -backend-config=backend.hcl` から始める |
| 「この AWS アカウントは … 用ではない」、`AWS account ID not allowed` | profile、`terraform.tfvars`、directory のどれかを取り違えている。**検査を外さず**、取り違えを直す |
| `Error acquiring the state lock` | ほかで実行中でないことを確かめてから、表示された ID で `terraform force-unlock <ID>` を実行する |
| apply の後に state を保存できなかった | `errored.tfstate` ができる。消さずに `terraform state push errored.tfstate` を実行する |
| `SSO session ... expired` | `aws sso login` の後にやり直す |
| bucket に移す前に手元の state を失った | `backend_override.tf` がある状態で `terraform init` をやり直し、`module.state` の各資源を `terraform import` で取り込む（例: `terraform import module.state.aws_ssm_parameter.environment /gwlab/environment`）。終わったら移行から続ける |
| state を壊した | bucket の版の管理から、前の版に戻す。古い版は 90 日、新しい 20 版は期限なく残る |

### 別の PC で続ける場合

両方の directory で、`terraform.tfvars`（`infra/envs` では `domain` も書く）と `backend.hcl` を作り直してから `terraform init -backend-config=backend.hcl` を実行する。`backend.hcl` の内容は次のとおり。

```hcl
bucket              = "gwlab-tfstate-dev-<アカウント ID>"
allowed_account_ids = ["<アカウント ID>"]
```

### dev を消す場合

長く使わないときは、`infra/envs/dev` だけを消すと費用がほぼ 0 になる。**dev のデータも消える。**

```bash
cd <repository>/infra/envs/dev
terraform plan -destroy -out=destroy.tfplan
terraform apply destroy.tfplan
terraform state list                    # 何も出ない（data. で始まる行は残ってよい）
```

- 途中で失敗したら、原因を直して最後までやり直す。止まったままにすると、最大で月約 67 USD がかかり続ける。
- terraform の外で作ったもの（復元の確認に使った RDS、手動の snapshot など）は消えない。console で RDS（instance、snapshot、残した自動バックアップ）、ECS、load balancer、CloudWatch の log group が残っていないことを確かめ、数日後に Cost Explorer で費用が止まったことを見る。
- ops が作った SSM の parameter（`/groupware-lab/`）も残る。無料で、次に作り直したときに使われる。
- 取得したドメインの更新料は止まらない。
- 数日だけ止めるなら、T-44 が用意する設定で task の数を 0 にする（月約 25 USD の割合で減り、データは残る）。

bootstrap は残す（月 0.01 USD 未満）。bootstrap は `prevent_destroy` で守っており、`terraform destroy` は失敗する。

## 5. state の保護

| 項目 | 設定 |
|---|---|
| 分離 | アカウントと bucket を環境ごとに分ける。もう一方のアカウントに読み取りも許可しない |
| 暗号化 | 保存時は SSE-S3、通信は TLS だけを許可 |
| 公開 | public access block をすべて有効、ACL は無効 |
| 消失 | 版の管理、`prevent_destroy` |
| 同時実行 | S3 の lock file（`use_lockfile`）。DynamoDB の table は使わない［3］ |
| 秘密情報 | 値を state に入れない。DB の password は RDS に作らせる。後のタスクも `random_password` などを使わない |

## 6. dev と prod の差

基本設計書 7.3 の値を使う。実装したタスクが `settings.tf` に足す。

| 設定 | dev | prod | タスク |
|---|---|---|---|
| `vpc_cidr`、`az_ids` | 2 章 | 2 章 | T-42（実装済み） |
| RDS のクラス | `db.t4g.micro` | `db.t4g.small` | T-43（実装済み。以下 T-43 の行は同じ） |
| RDS の storage の自動拡張の上限 | 使わない（20 GB 固定） | 100 GB（満杯で月 13.80 USD） | T-43 |
| RDS の Extended Support | 無効 | 無効。標準サポートが終わると追加料金がかかるため | T-43 |
| Multi-AZ | なし | なし（変数で変更できる） | T-43 |
| RDS のバックアップの保持日数 | 1 | 35（C-4 の回答） | T-43 |
| 削除防止（`protect_data`） | なし | あり | T-43（DB と bucket）、T-44 |
| API の大きさと数 | 0.25 vCPU、0.5 GB × 1 | 0.25 vCPU、1 GB × 2 | T-44 |
| Fargate Spot | 選べる（既定は使わない） | 使わない | T-44 |
| ログの保持（`log_retention_days`） | 14 日 | 1 年 | T-43（DB の log）、T-44、T-45 |

**Fargate Spot:** dev の `settings.tf` の `fargate_spot` を `true` にして apply すると切り替わる形で、T-44 が作る。通常の料金から最大 70% 安くなるが［5］、AWS の都合で 2 分前の通知の後に止まる。東京の ARM の単価は確認できていない。

### 確認事項の回答との関係

回答は、C-3 が「所有するドメインの subdomain」、C-4 が「35 日」、C-5 が「概算の約 1.2 倍」である（2026-12-26）。次の表は、回答の前に比べた内容である。

| 事項 | 回答による違い |
|---|---|
| C-3 独自ドメイン | 使う場合、T-44 が証明書と DNS を足し、ALB の受信を 443 にする。使わない場合は受信が 80 になる。どちらも `alb` の受信の規則を 1 つ足すだけである。使わない場合、ブラウザーと CloudFront の間の TLS の最低 version は TLSv1 に固定される［4］ |
| C-4 バックアップの世代 | 保持日数は 1〜35 日の間なら停止せずに変えられる。月次の長期保存は T-46 が別に足す |
| C-5 予算額 | 予算アラートの変数の値だけが変わる。通知だけなら無料［6］。概算の 1.2 倍なら、dev は 80 USD、prod は開始時 140 USD（4 TB に近づいたら 220 USD） |

## 7. 月額の概算

730 時間、税抜き。単価を 2026-12-10〜18 公開の料金データで確かめ直した。内訳は[基本設計書](../basic-design.md) 7.4 にある。

| 環境 | T-02 の概算 | T-42 の概算 |
|---|---|---|
| dev | 約 67 USD | 約 67 USD |
| prod（ファイルなし） | 約 114 USD | **約 116 USD** |
| prod（4 TB） | 約 180 USD（最大約 239） | **約 182 USD（最大約 241）** |

**増えた理由:** SES の新しいアカウントは Essentials プランから始まり、送信料が 1,000 通あたり 0.10 USD ではなく 0.16 USD になる［10］。月 3 万通で 1.80 USD 増える。SES の console の **Pricing plan** で **Cancel plan** を選ぶと従量制に戻り、元の額になる。追加の機能は使わないので、解約を勧める（ユーザーの作業。T-53）。

dev と prod を両方動かす間は、合計で月約 183 USD（ファイルなし）になる。

T-42 で作る資源の費用は次のとおり。

| 資源 | 月額（USD） |
|---|---|
| VPC、subnet、route table、internet gateway、security group、S3 の gateway endpoint | 0 |
| state の bucket（数 MB） | 0.01 未満 |
| 環境の印（SSM の standard parameter） | 0 |

したがって、ネットワークまでの apply では費用はほぼかからない。public IPv4 の料金は、task が起動してから 1 つにつき月 3.65 USD かかる。

T-43 で単価と構成を見直し、**月額は変わらない**。DB の log は CloudWatch の見込みの量に収まる。

別にかかるもの（概算に含めていない）:

| 項目 | 額 |
|---|---|
| Intelligent-Tiering への移行 | 1,000 個ごとに 0.01 USD（1 回だけ）。アプリが送信時に指定するので 0（[データの設計](aws-data.md) 3 章） |
| ECR の image | 約 0.07 GB × 0.10 USD × 残す世代の数。10 世代で月約 0.07 USD |
| 削除したファイルの旧版（7 日） | 削除 100 GB ごとに約 0.58 USD |
| prod の API から、別の AZ の DB への通信 | 少量の見込み。実測は T-53 |

独自ドメイン（C-3）ごとの差:

| 案 | 追加の費用 |
|---|---|
| 所有するドメインの subdomain | 今の DNS に record を足すだけなら 0。環境ごとに Route 53 の hosted zone を作るなら、2 つで月 1.00 USD |
| 新しく取得 | 上に加えて、`.com` が年 16 USD、`.click` が年 3 USD |
| 使わない | 0 |

バックアップの世代（C-4）ごとの差:

| 案 | 月額（prod） |
|---|---|
| 7 日 | ほぼ 0。確保した storage と同じ量（20 GB）まで無料［7］ |
| 35 日 | 約 1.90 USD（無料分を 20 GB 超えると仮定。概算に含めている）。変更が 1 日 1 GB なら約 3.33 USD。**transaction log の量は未確認**で、圧縮されない最悪の場合は約 60 USD。T-52 で測る |
| 35 日と月次の長期保存 | 上に加えて、世代の数に比例して増える（次の表） |

| 月次の長期保存の月額（最大） | 1 年後 | 2 年後 | 5 年後 |
|---|---|---|---|
| RDS の snapshot（1 世代 20 GB） | 22.80 USD | 45.60 USD | 114.00 USD |
| dump を S3 の Deep Archive に置く（1 世代 5 GB と仮定） | 0.12 USD | 0.24 USD | 0.60 USD |

- 長期保存を選ぶ場合は、dump と Deep Archive を勧める。取り出しに 12 時間以上かかり、dump を作る処理が要る。
- 実際のバックアップの量は T-53 で測る。

## 8. 根拠

確認日はすべて 2026-12-26。

| No. | 内容 | URL |
|---|---|---|
| 1 | VPC origin の条件、対象外の AZ | https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-vpc-origins.html |
| 2 | ECR の layer の bucket | https://docs.aws.amazon.com/AmazonECR/latest/userguide/vpc-endpoints.html |
| 3 | S3 backend の lock、`allowed_account_ids` | https://developer.hashicorp.com/terraform/language/backend/s3 |
| 4 | CloudFront の既定の証明書と TLS の version | https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/DownloadDistValuesGeneral.html |
| 5 | Fargate Spot の割引 | https://aws.amazon.com/fargate/pricing/ |
| 6 | AWS Budgets の料金 | https://aws.amazon.com/aws-cost-management/aws-budgets/pricing/ |
| 7 | RDS のバックアップの無料分、保持日数の変更 | https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_WorkingWithAutomatedBackups.html 、 https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_WorkingWithAutomatedBackups.BackupRetention.html |
| 8 | 東京 region の単価（AWS Price List、2026-12-10〜18 公開） | `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/{サービス}/current/ap-northeast-1/index.csv` |
| 9 | ドメインの料金 | https://aws.amazon.com/route53/pricing/ からリンクされた TLD ごとの料金表（PDF） |
| 10 | SES の料金プラン | https://docs.aws.amazon.com/ses/latest/dg/pricing-plans.html 、https://aws.amazon.com/ses/pricing/ |

## 9. 検査とテスト

| 内容 | 実行 |
|---|---|
| 形式、validate、`terraform test`、trivy | `.github/scripts/terraform-check.sh`（CI の `terraform`） |
| dev と prod の file の一致、アカウントの検査の設定が残っていること | `npm run test`（`scripts/infra/`） |

`terraform test` は、AWS に接続しない mock provider だけを使う。mock のないテストがあると、実行する前に検査が失敗する。**`infra/envs/{dev,prod}` と `infra/bootstrap/{dev,prod}` で AI が `plan` / `apply` を実行しない。**

### dev で確かめること（T-52）

Floci と mock では確かめられない。DB、ファイル、メール、秘密情報の項目は[データの設計](aws-data.md) 7 章にある。

| 内容 | 期待する結果 |
|---|---|
| dev の profile で `infra/envs/prod` を plan する | 止まる |
| `apply` 後の `plan` | 差分がない |
| `apne1-az1`、`apne1-az4` が、新しいアカウントで使える | subnet を作れる。使えない場合は `settings.tf` の `az_ids` を直す（`apne1-az2` が候補） |
| security group の制限 | 表にない経路（worker から API、ALB から DB、internet から task の public IP address）に接続できない |
| security group の送信の規則 | 新しい group に AWS が付ける「すべて許可」が残っていない（Floci では API によって結果が食い違い、確かめられなかった） |
| private subnet | internet に出られない |
| S3 の endpoint の policy | 自分の bucket は使え、ECR から image を取得でき、別のアカウントの bucket は拒否される |
| state の bucket | HTTP と匿名のアクセスが拒否される。2 つの plan を同時に実行すると、片方が lock で止まる |

## 10. 後のタスクへの引き継ぎ

| タスク | 内容 |
|---|---|
| T-44、T-47 | アプリの SSM parameter は `/groupware-lab/` に置き、role に `parameter/gwlab/*` を許可しない。広い範囲に書き込める role には、`parameter/gwlab/environment` の変更と削除の Deny を付ける |
| T-44 | `module.permissions.policy_arns` を role に付ける。master の secret（`module.database.master_user_secret_arn`）を読む role は、`ops bootstrap` 専用に分ける。`DB_CA` には東京の CA を渡す（[データの設計](aws-data.md) 2 章）。証明書と DNS を作る。DNS を Route 53 に委任する場合は、`module.mail.dns_records` も terraform で登録する。worker は `infra/modules/worker`（cluster は `module.api` の `cluster_arn`、権限は `policy_arns["worker"]`）。ops の起動は `infra/modules/ops`（同じ cluster、権限は `policy_arns["ops"]`、`DB_CA` と `AWS_TARGET=aws` を渡し、subnet と `assign_public_ip` は worker と同じにする）。環境変数の `MAIL_FROM` は `module.mail.sender_address`、`APP_ORIGIN` は `https://{domain}`。ops の `cpu_architecture` は `ARM64`、security group は受信の規則のないものにする。公開 IP がないと image を取得できない。NAT は足さない |
| T-44 | `alb` の受信を足す（VPC origin を作ると AWS が作る `CloudFront-VPCOrigins-Service-SG` を許可する）。task の subnet は `public_subnet_ids`、`assign_public_ip = true`。CloudFront の証明書用に `us-east-1` の provider を足すときも `allowed_account_ids` を付け（ないとテストが失敗する）、`*.tftest.hcl` にその alias の `mock_provider` も足す。ECR は残す世代の数を決める。task の数を `settings.tf` で 0 にできるようにする |
| T-45 | 予算アラートは `infra/bootstrap/` に置く。dev を消しても残り、消し忘れに気づけるためである。bootstrap に足す資源は `depends_on = [module.state]` で印に依存させる（ないと単体テストが失敗する）。`db.t4g` の CPU credit は、使い切り続けると月 90〜100 USD になりうる（dev の予算は約 4 日で超える）。`CPUSurplusCreditsCharged` の alarm を dev にも置き、予算には予測の通知も付ける。DB の log group（`/aws/rds/instance/gwlab/postgresql`）を読める人を運用者に限る。DB の空き容量の alarm は、自動拡張（空き 10%）より前に鳴らす。metric の分類に user ID や path を使わない。VPC flow log の要否を決める（保存先を S3 にすると、CloudWatch の半額になる）。ops の起動の失敗を監視する（EventBridge の `FailedInvocations`、log の `ops_failed`、`ops_timeout`、`ops_tenant_failed`、長く残る作成待ち。[システム管理](tenant-admin.md) 9 章）。dev を対象にするかも決める。ops の起動の多さ（EventBridge の `Invocations`、log の `provision_skipped` の急増）も監視する |
| T-46 | 別アカウントに snapshot を複製する場合は、自分で管理する KMS の鍵が必要で、prod を作る前に変える。PostgreSQL の復元では、master の password の管理を同時に指定できないので、復元の後で有効にする。復元した DB に切り替える手順では、削除防止（`prevent_destroy`）と terraform の state の扱いを決める。復元で作る DB にも Extended Support の無効化を指定する。復元の確認に使った DB は、その日に消す（prod と同じ大きさで月約 39 USD） |
| T-47 | GitHub Actions の role に、state の bucket への権限を与えない |
| T-52 | 全資源がある状態で、dev の destroy と再作成を確かめる。rule の role で ops を起動できること、`PutEvents` の正しい 1 件が通りほかの entry との混在が拒否されること、ops の実行時間を確かめる |
| 全タスク | 資源は dev と prod の `main.tf` に同じ内容で足し、差は `settings.tf` に書く。dev は `terraform destroy` で消し切れる設定（RDS の `skip_final_snapshot = true` と `delete_automated_backups = true`、S3 の `force_destroy = true`、ECR の `force_delete = true`、削除防止なし）、**prod は必ず逆の値**にする。module の変数は安全な側を既定にし、T-43 と T-44 は prod の値を `infra/envs/prod/tests/` で確かめる。log group は保持日数をつけて terraform で先に作る |
