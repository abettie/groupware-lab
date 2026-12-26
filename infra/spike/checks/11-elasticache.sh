#!/usr/bin/env bash
# ElastiCache: 作成、接続、AUTH/TLS、再起動後のデータ。
CHECK_NAME=11-elasticache
source "$(dirname "$0")/../lib.sh"
floci_up
preflight
run_py() {
  guard_endpoint
  clean_env UV_CACHE_DIR="$WORK/uv-cache" CACHE_TOKEN="$(secret cache)" \
    uv run --quiet --no-project --with-requirements "$SPIKE_DIR/py/requirements.txt" python "$SPIKE_DIR/py/elasticache.py" "$@"
}
section run_py create
compose restart >/dev/null 2>&1
wait_api
sleep 3
section run_py verify composeRestart
compose down >/dev/null 2>&1
floci_up
sleep 3
section run_py verify down_up
section run_py delete
