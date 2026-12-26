#!/usr/bin/env bash
# ECS(Fargate) + ALB、ECR。
CHECK_NAME=07-ecs
source "$(dirname "$0")/../lib.sh"
floci_up
preflight
run_py() {
  guard_endpoint
  clean_env UV_CACHE_DIR="$WORK/uv-cache" NGINX_IMAGE="$NGINX_IMAGE" PG_IMAGE="$PG_IMAGE" AWSCLI_IMAGE="$AWSCLI_IMAGE" \
    DB_PW="$(secret rds)" APP_SECRET="$(secret app)" \
    uv run --quiet --no-project --with-requirements "$SPIKE_DIR/py/requirements.txt" python "$SPIKE_DIR/py/$1" "${@:2}"
}
section run_py ecs.py
section run_py ecr.py hostname
export FLOCI_SERVICES_ECR_URI_STYLE=path
floci_up
preflight
section run_py ecr.py path
unset FLOCI_SERVICES_ECR_URI_STYLE

# S3 の認可を有効にし、task への認証情報の渡し方を変えて確認する。
export FLOCI_SERVICES_S3_ENFORCE_AUTH=true
floci_up
preflight
section run_py ecs_auth.py default
section run_py ecs_auth.py env-test
export FLOCI_SERVICES_ECS_TASK_ROLE_CREDENTIALS_ENABLED=true FLOCI_SERVICES_ECS_DOCKER_NETWORK=gwspike-net
floci_up
preflight
section run_py ecs_auth.py task-role
info "task-roleで増えるコンテナ" "$(docker ps -a --filter label=floci_namespace=gwspike --format '{{.Names}} {{.Image}} [{{.Ports}}];' | grep -vE 'registry|valkey' | tr '\n' ' ')"
unset FLOCI_SERVICES_S3_ENFORCE_AUTH FLOCI_SERVICES_ECS_TASK_ROLE_CREDENTIALS_ENABLED FLOCI_SERVICES_ECS_DOCKER_NETWORK
floci_up
