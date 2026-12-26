#!/usr/bin/env bash
CHECK_NAME=06-cognito
source "$(dirname "$0")/../lib.sh"
floci_up
preflight
run_py() {
  USER_PW="$(secret cognito)"
  guard_endpoint
  clean_env USER_PW="$USER_PW" UV_CACHE_DIR="$WORK/uv-cache" uv run --quiet --no-project \
    --with-requirements "$SPIKE_DIR/py/requirements.txt" python "$SPIKE_DIR/py/cognito.py"
}
section run_py
