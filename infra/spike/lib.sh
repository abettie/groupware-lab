# shellcheck shell=bash
# 共通処理。aws / terraform / SDK は、必ずここの wrapper 経由で実行する。
set -euo pipefail
# 呼び出し元の設定で、別の project や別の Docker を操作しないようにする。
unset "${!COMPOSE_@}" DOCKER_HOST DOCKER_CONTEXT

SPIKE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$SPIKE_DIR/.work"
RESULTS="$WORK/results"
mkdir -p "$RESULTS" "$WORK/home" "$WORK/tmp"
chmod 700 "$WORK"
[[ -z "${CHECK_NAME:-}" ]] || : >"$RESULTS/$CHECK_NAME.tsv"

export FLOCI_PORT="${FLOCI_PORT:-4566}"
ENDPOINT="http://127.0.0.1:${FLOCI_PORT}"
REGION=ap-northeast-1
# 以下の image 名は checks/*.sh が使う。
export PG_IMAGE=postgres:17.4-alpine@sha256:7062a2109c4b51f3c792c7ea01e83ed12ef9a980886e3b3d380a7d2e5f6ce3f5
export MYSQL_IMAGE=mysql:8.4.4@sha256:23818b7d7de427096ab1427b2e3d9d5e14a5b933f9a4431a482d6414bc879091
export NGINX_IMAGE=nginx:1.29.4-alpine@sha256:4870c12cd2ca986de501a804b4f506ad3875a0b1874940ba0a2c7f763f1855b2
export AWSCLI_IMAGE=amazon/aws-cli:2.34.0@sha256:97cc5f847898f54432492c128408c62e0df2153d9ad36573be8e5a03826123b0

# 環境を空にして実行する。HOME も差し替えて ~/.aws に触れないようにする。
clean_env() {
  env -i PATH="$PATH" HOME="$WORK/home" TMPDIR="$WORK/tmp" LANG=C.UTF-8 \
    AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null \
    AWS_EC2_METADATA_DISABLED=true \
    AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test \
    AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION" AWS_PAGER= \
    AWS_ENDPOINT_URL="$ENDPOINT" SPIKE_WORK="$WORK" CHECK_NAME="${CHECK_NAME:-misc}" \
    "$@"
}

guard_endpoint() {
  [[ "$ENDPOINT" =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || { echo "endpoint が 127.0.0.1 ではありません: $ENDPOINT" >&2; exit 1; }
}

awsl() {
  guard_endpoint
  clean_env aws --endpoint-url "$ENDPOINT" --no-cli-pager "$@"
}

# 公開 DNS に頼る host 名は、解決結果がすべて loopback でなければ中断する。
require_loopback() {
  python3 -I - "$1" <<'PY' || { echo "$1 が loopback を指していないため中断します" >&2; exit 1; }
import ipaddress
import socket
import sys

try:
    ips = sorted({a[4][0] for a in socket.getaddrinfo(sys.argv[1], None)})
except OSError as e:
    sys.exit(f"名前解決できません: {sys.argv[1]} {e}")
bad = [ip for ip in ips if not ipaddress.ip_address(ip).is_loopback]
if bad or not ips:
    sys.exit(f"loopback でない address があります: {sys.argv[1]} {bad}")
print(f"{sys.argv[1]} {ips}")
PY
}

# terraform の s3control は localhost.floci.io を使い、実際には先頭に account ID が付く。
S3CONTROL_HOSTS=(localhost.floci.io 000000000000.localhost.floci.io)

tf() {
  guard_endpoint
  local host
  for host in "${S3CONTROL_HOSTS[@]}"; do require_loopback "$host" >/dev/null; done
  clean_env TF_IN_AUTOMATION=1 TF_PLUGIN_CACHE_DIR="$WORK/tf-plugins" TF_VAR_endpoint="$ENDPOINT" terraform "$@"
}

py() {
  guard_endpoint
  clean_env UV_CACHE_DIR="$WORK/uv-cache" uv run --quiet --no-project \
    --with-requirements "$SPIKE_DIR/py/requirements.txt" python "$@"
}

preflight() {
  guard_endpoint
  local account
  account="$(awsl sts get-caller-identity --query Account --output text)"
  [[ "$account" == 000000000000 ]] || { echo "Floci ではない可能性があるため中断します" >&2; exit 1; }
}

compose() { docker compose -p gwspike -f "$SPIKE_DIR/compose.yaml" "$@"; }

wait_api() {
  local i
  for ((i = 0; i < 600; i++)); do
    curl -fsS -o /dev/null --max-time 2 "$ENDPOINT/_floci/health" 2>/dev/null && return 0
    sleep 0.2
  done
  echo "Floci の API が応答しません" >&2
  return 1
}

floci_up() {
  mkdir -p "$WORK/tf-plugins"
  compose up -d --quiet-pull >/dev/null 2>&1 || compose up -d
  wait_api
}

# WSL2 は時刻の補正で date が戻ることがあるので、起動からの経過時間を使う。
now_ms() { awk '{printf "%d", $1 * 1000}' /proc/uptime; }

# 結果は 1 行ずつ「判定 項目名 実測値」で出す。
emit() {
  local level="$1" name="$2"
  shift 2
  local value
  value="$(printf '%s' "$*" | tr '\n\t' '  ' | cut -c1-600)"
  printf '%s\t%s\t%s\n' "$level" "$name" "$value" | tee -a "$RESULTS/${CHECK_NAME:-misc}.tsv"
}
pass() { emit PASS "$@"; }
fail() { emit FAIL "$@"; }
info() { emit INFO "$@"; }

# expect_eq 項目名 期待値 実測値
expect_eq() {
  if [[ "$2" == "$3" ]]; then pass "$1" "$3"; else fail "$1" "expected=$2 actual=$3"; fi
}
# expect_ok 項目名 command... : 成功すれば PASS
expect_ok() {
  local name="$1" out
  shift
  local rc=0
  out="$("$@" 2>&1)" || rc=$?
  if [[ $rc -eq 0 ]]; then pass "$name" "$out"; else fail "$name" "exit=$rc $out"; fi
}
# expect_ng 項目名 期待するエラー(正規表現) command... : そのエラーで拒否されれば PASS
expect_ng() {
  local name="$1" pattern="$2" out
  shift 2
  if out="$("$@" 2>&1)"; then
    fail "$name" "拒否されず成功した: $out"
  elif grep -qE "$pattern" <<<"$out"; then
    pass "$name" "$(grep -E "$pattern" <<<"$out" | head -n 2)"
  else
    fail "$name" "想定外のエラー: $out"
  fi
}

# 項目をまとめた関数を実行する。途中で失敗しても次の項目へ進む。
section() {
  local rc=0
  set +e
  (
    set -euo pipefail
    "$@"
  )
  rc=$?
  set -e
  [[ $rc -eq 0 ]] || fail "$1" "途中で中断 (exit $rc)。log を参照"
}

secret() {
  local file="$WORK/secret-$1"
  [[ -s "$file" ]] || (umask 077 && printf 'Aa1!%s' "$(openssl rand -hex 12)" >"$file")
  cat "$file"
}
