#!/usr/bin/env bash
# 起動時間、待機時のメモリー、port の変更。実行すると Floci の volume を作り直す。
CHECK_NAME=01-boot
source "$(dirname "$0")/../lib.sh"

mem() { docker stats --no-stream --format '{{.MemUsage}}' "$1"; }

boot_time() {
  local s i
  for i in 1 2 3; do
    compose down -v >/dev/null 2>&1
    s=$(now_ms)
    compose up -d >/dev/null 2>&1
    wait_api
    info "cold起動ms(volumeなし)_$i" "$(($(now_ms) - s))"
  done
  for i in 1 2 3; do
    compose stop >/dev/null 2>&1
    s=$(now_ms)
    compose up -d >/dev/null 2>&1
    wait_api
    info "warm起動ms(stop後)_$i" "$(($(now_ms) - s))"
  done
  sleep 30
  info "待機時メモリー" "$(mem gwspike-floci)"
  info "free-m(待機時)" "$(free -m | sed -n 2p)"
}

urls() {
  local name="probe-$RANDOM"
  awsl sqs create-queue --queue-name "$name" --query QueueUrl --output text
  awsl s3 mb "s3://$name" >/dev/null
  awsl s3 presign "s3://$name/x" | cut -d'?' -f1
  awsl ecr create-repository --repository-name "$name" --query repository.repositoryUri --output text
}

port_change() {
  export FLOCI_PORT=14566
  ENDPOINT=http://127.0.0.1:14566
  floci_up
  preflight
  info "port14566_BASE_URL未指定のURL" "$(urls)"
  export FLOCI_BASE_URL=http://localhost:14566
  floci_up
  info "port14566_BASE_URL指定のURL" "$(urls)"
}

range_change() {
  export RDS_PORT_BASE=17001 RDS_PORT_MAX=17003 CACHE_PORT_BASE=16379 CACHE_PORT_MAX=16380
  floci_up
  preflight
  awsl rds create-db-instance --db-instance-identifier port-probe --engine postgres \
    --db-instance-class db.t4g.micro --allocated-storage 20 \
    --master-username gwadmin --master-user-password "$(secret rds)" >/dev/null
  awsl rds wait db-instance-available --db-instance-identifier port-probe
  local port
  port=$(awsl rds describe-db-instances --db-instance-identifier port-probe --query 'DBInstances[0].Endpoint.Port' --output text)
  expect_eq "RDS範囲変更_返るport" 17001 "$port"
  sleep 5
  expect_ok "RDS範囲変更_host接続" docker run --rm --network host --label gwspike=1 -e PGPASSWORD="$(secret rds)" "$PG_IMAGE" \
    psql -h 127.0.0.1 -p "$port" -U gwadmin -d postgres -Atc 'select 1'
  info "RDS子コンテナのport公開" "$(docker ps --filter label=floci_namespace=gwspike --format '{{.Names}}=[{{.Ports}}]')"
  awsl rds delete-db-instance --db-instance-identifier port-probe --skip-final-snapshot >/dev/null
  awsl elasticache create-replication-group --replication-group-id port-probe --replication-group-description probe --engine valkey >/dev/null
  sleep 10
  port=$(awsl elasticache describe-replication-groups --replication-group-id port-probe --query 'ReplicationGroups[0].NodeGroups[0].PrimaryEndpoint.Port' --output text)
  expect_eq "ElastiCache範囲変更_返るport" 16379 "$port"
  # shellcheck disable=SC2016 # $4 は RESP の文字なので展開しない
  expect_eq "ElastiCache範囲変更_host接続" "+PONG" "$( (exec 3<>"/dev/tcp/127.0.0.1/$port"; printf '*1\r\n$4\r\nPING\r\n' >&3; head -n1 <&3) | tr -d '\r')"
  awsl elasticache delete-replication-group --replication-group-id port-probe >/dev/null
  sleep 5
}

alb_port_change() {
  export ALB_HTTP_PORT=18080
  floci_up
  preflight
  local subnets lb
  subnets=$(awsl ec2 describe-subnets --query 'Subnets[0:2].SubnetId' --output text)
  # shellcheck disable=SC2086 # subnet ID は空白で区切って渡す
  lb=$(awsl elbv2 create-load-balancer --name port-probe --subnets $subnets --query 'LoadBalancers[0].LoadBalancerArn' --output text)
  awsl elbv2 create-listener --load-balancer-arn "$lb" --protocol HTTP --port 18080 \
    --default-actions 'Type=fixed-response,FixedResponseConfig={StatusCode=200,ContentType=text/plain,MessageBody=ok}' >/dev/null
  sleep 2
  expect_eq "ALB_listener_port変更(18080)" ok "$(curl -fsS --max-time 5 http://127.0.0.1:18080/)"
  awsl elbv2 delete-load-balancer --load-balancer-arn "$lb"
  unset ALB_HTTP_PORT
}

section boot_time
section port_change
section range_change
section alb_port_change
# 後続の検証のため、volume を消して既定の port に戻す。
compose down -v >/dev/null 2>&1
