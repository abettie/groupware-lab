# T-01 Floci の実機検証(spike)

Floci 2.7.0 で使える範囲を確かめる検証用コード。T-06 で正式な local 環境に置き換えて削除する。

## 必要なもの

Docker(Compose 含む)、AWS CLI v2、terraform 1.14 以上、uv、jq、openssl、curl。

## 手順

```bash
./run.sh            # 全検証を順番に実行する(数十分)
./run.sh 02 07      # 指定した検証だけ実行する
./cleanup.sh        # この検証で作ったコンテナ、volume、network を消す
```

結果は `.work/results/` に残る。`*.tsv` は 1 行が「判定(PASS / FAIL / INFO)、項目名、実測値」。
`FAIL` は「AWS と同じ挙動にならなかった」ことを含むので、実行後に内容を確認する。

`01`、`12`、`13` は Floci の volume を消してから始める。

`.work/` には検証用の password、鍵、token、state が残る。結果の照合が済んだら削除する。

## 注意

- Docker socket を渡すコンテナは、PC の root 相当の権限を持つ。port は `127.0.0.1` だけに公開する。
- aws、terraform、SDK は `lib.sh` の wrapper 経由で実行する。環境変数を空にし、`~/.aws` を読ませず、
  endpoint が `127.0.0.1` で account が `000000000000` であることを確認する。直接実行しない。
- 実行のたびに必要な値(DB の password など)は乱数で作り `.work/` に置く。commit しない。
- 一部の検証は `FLOCI_*` を変えて Floci を作り直す。同時に 2 つ実行しない。
- ECR の backing registry(`floci-aws-gwspike-ecr-registry`)は `compose down` では消えないので、`cleanup.sh` を使う。
- Floci 本体、ElastiCache、ECR registry の image は `compose.yaml` で digest に固定する。RDS は、固定すると engine version の
  指定が実際の server に反映されなくなるので固定しない。ECS task の一部と valkey の client も tag だけの指定である。
- terraform の S3 は S3 Control も使うので、`localhost.floci.io`(公開 DNS で 127.0.0.1 を返す)を名前解決できる必要がある。解決結果に loopback 以外があれば `lib.sh` の `tf()` は中断する。
