#!/usr/bin/env bash
# この検証で作ったコンテナ、volume、network だけを消す。prune は使わない。
set -euo pipefail
# 呼び出し元の設定で、別の project や別の Docker を操作しないようにする。
unset "${!COMPOSE_@}" DOCKER_HOST DOCKER_CONTEXT
cd "$(dirname "$0")"

NS_LABEL=floci_namespace=gwspike
MINE_LABEL=gwspike=1

# 先に Floci を止める。動いたままだと ECS service が task を作り直す。
docker compose -p gwspike -f compose.yaml stop >/dev/null 2>&1 || true

remove() {
  local kind="$1" label="$2" ids
  case "$kind" in
    container) ids=$(docker ps -aq --filter "label=$label") ;;
    volume) ids=$(docker volume ls -q --filter "label=$label") ;;
    network) ids=$(docker network ls -q --filter "label=$label") ;;
  esac
  [[ -z "$ids" ]] && return 0
  # shellcheck disable=SC2086 # ID は空白で区切って渡す
  case "$kind" in
    container) docker rm -f -v $ids >/dev/null ;;
    volume) docker volume rm $ids >/dev/null ;;
    network) docker network rm $ids >/dev/null ;;
  esac
}

remove container "$NS_LABEL"
remove container "$MINE_LABEL"
docker compose -p gwspike -f compose.yaml down -v --remove-orphans >/dev/null 2>&1 || true
remove volume "$NS_LABEL"
remove network "$NS_LABEL"

echo "--- 残り(コンテナ / volume / network)"
docker ps -a --format '{{.Names}} {{.Status}}'
docker volume ls --format '{{.Name}}'
docker network ls --format '{{.Name}}'
