#!/usr/bin/env bash
# 検証項目 12(永続化)と 14(メモリー)。最初に cleanup.sh で空の状態にする。
CHECK_NAME=12-persist-memory
source "$(dirname "$0")/../lib.sh"
"$SPIKE_DIR/cleanup.sh" >/dev/null
floci_up
preflight
run_py() {
  guard_endpoint
  clean_env UV_CACHE_DIR="$WORK/uv-cache" PG_IMAGE="$PG_IMAGE" NGINX_IMAGE="$NGINX_IMAGE" \
    LAST_SUFFIX="${FLOCI_STORAGE_MODE:-hybrid}" DB_PW="$(secret rds)" USER_PW="$(secret cognito)" \
    uv run --quiet --no-project --with-requirements "$SPIKE_DIR/py/requirements.txt" python "$SPIKE_DIR/py/persist.py" "$@"
}
section run_py create
sleep 20 # hybrid の非同期の書き出しを待つ。

compose restart >/dev/null 2>&1
wait_api
section run_py verify restart

compose down >/dev/null 2>&1 || info "compose_downの失敗" "$?"
floci_up
section run_py verify down_up

sleep 20
docker kill gwspike-floci >/dev/null
info "kill直後に残る子コンテナ" "$(docker ps --filter label=floci_namespace=gwspike --format '{{.Names}};')"
floci_up
section run_py verify kill

# 書き込みの直後に kill する。
section run_py last-write
docker kill gwspike-floci >/dev/null
floci_up
section run_py verify-last kill直後
# storage mode を persistent にすると、直後の kill でも残るかを確認する。
export FLOCI_STORAGE_MODE=persistent
floci_up
preflight
section run_py last-write
docker kill gwspike-floci >/dev/null
floci_up
section run_py verify-last persistent_kill直後
unset FLOCI_STORAGE_MODE
floci_up

info "imageのサイズ" "$(docker images --format '{{.Repository}}:{{.Tag}}={{.Size}};' | grep -E 'floci|postgres|mysql|valkey|nginx|registry|mailpit' | tr '\n' ' ')"
