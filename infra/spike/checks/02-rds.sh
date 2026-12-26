#!/usr/bin/env bash
# RDS: PostgreSQL と MySQL を順番に検証する。
CHECK_NAME=02-rds
source "$(dirname "$0")/../lib.sh"
floci_up
preflight

PW="$(secret rds)"
PW_A="$(secret app-a)"
PW_B="$(secret app-b)"
PORT=0
ID=""

# docker run が終了後も戻らないことが一度あったので、上限を付ける。
client() { timeout 120 docker run --rm -i --network host --label gwspike=1 "$@"; }
# sql ユーザー パスワード DB  (SQL は標準入力)
sql() {
  if [[ $ENGINE == postgres ]]; then
    client -e PGPASSWORD="$2" -e PGCONNECT_TIMEOUT=5 "$PG_IMAGE" \
      psql -h 127.0.0.1 -p "$PORT" -U "$1" -d "$3" -v ON_ERROR_STOP=1 -qAt
  else
    client -e MYSQL_PWD="$2" "$MYSQL_IMAGE" \
      mysql -h 127.0.0.1 -P "$PORT" -u "$1" --default-character-set=utf8mb4 --connect-timeout=5 -N -B "$3"
  fi
}
q() { sql "$1" "$2" "$3" <<<"$4"; }
MASTER=gwadmin
admin_db() { [[ $ENGINE == postgres ]] && echo postgres || echo mysql; }

# 時間の計測には、起動済みの client コンテナに docker exec する(docker run の時間を含めない)。
start_probe() {
  local image=$PG_IMAGE
  [[ $ENGINE == mysql ]] && image=$MYSQL_IMAGE
  docker rm -f -v gwspike-dbprobe >/dev/null 2>&1 || true
  docker run -d --name gwspike-dbprobe --label gwspike=1 --network host --entrypoint sleep "$image" infinity >/dev/null
}
connect_once() {
  if [[ $ENGINE == postgres ]]; then
    docker exec -e PGPASSWORD="$PW" -e PGCONNECT_TIMEOUT=2 gwspike-dbprobe \
      psql -h 127.0.0.1 -p "$PORT" -U $MASTER -d postgres -qAtc 'select 1'
  else
    docker exec -e MYSQL_PWD="$PW" gwspike-dbprobe \
      mysql -h 127.0.0.1 -P "$PORT" -u $MASTER --connect-timeout=2 -N -B -e 'select 1' mysql
  fi >/dev/null 2>&1
}
db_status() {
  awsl rds describe-db-instances --db-instance-identifier "$1" --query 'DBInstances[0].DBInstanceStatus' --output text
}
is_available() { [[ $(db_status "$1") == available ]]; }
snapshot_available() {
  [[ $(awsl rds describe-db-snapshots --db-snapshot-identifier "$1" --query 'DBSnapshots[0].Status' --output text) == available ]]
}
# poll 開始時刻ms command... : 0.2 秒の間隔で成功するまで試し、「経過ms(試行回数)」を出す。
poll() {
  local s=$1 n=0
  shift
  while (($(now_ms) - s < 300000)); do
    n=$((n + 1))
    if "$@"; then
      echo "$(($(now_ms) - s))ms(試行${n}回)"
      return 0
    fi
    sleep 0.2
  done
  echo "300秒以内に成功しません" >&2
  return 1
}
# measure 項目名 開始時刻ms : available と接続成功を並行して測る。
measure() {
  local a="$WORK/tmp/poll-available" c="$WORK/tmp/poll-connect" pa pc
  poll "$2" is_available "$ID" >"$a" &
  pa=$!
  poll "$2" connect_once >"$c" &
  pc=$!
  wait "$pa"
  wait "$pc"
  info "${ENGINE}_$1_availableまで" "$(cat "$a")"
  info "${ENGINE}_$1_接続できるまで" "$(cat "$c")"
}

endpoint_port() {
  awsl rds describe-db-instances --db-instance-identifier "$1" --query 'DBInstances[0].Endpoint.Port' --output text
}
wait_db() { poll "$(now_ms)" connect_once >/dev/null; }
containers() { docker ps -a --filter label=floci_namespace=gwspike --filter label=io.floci.service=rds --format '{{.Names}} {{.ID}} {{.Status}} [{{.Ports}}]'; }

create() {
  local s
  s=$(now_ms)
  awsl rds create-db-instance --db-instance-identifier "$ID" --engine "$ENGINE" --engine-version "$VERSION" \
    --db-instance-class db.t4g.micro --allocated-storage 20 \
    --master-username $MASTER --master-user-password "$PW" >/dev/null
  info "${ENGINE}_create応答ms" "$(($(now_ms) - s))"
  PORT=$(endpoint_port "$ID")
  measure "作成" "$s"
  info "${ENGINE}_endpoint" "$(awsl rds describe-db-instances --db-instance-identifier "$ID" --query 'DBInstances[0].[Endpoint.Address,Endpoint.Port,EngineVersion]' --output text)"
  local actual
  actual=$(q $MASTER "$PW" "$(admin_db)" 'select version()')
  if [[ $actual == *"$VERSION"* ]]; then pass "${ENGINE}_指定version($VERSION)が実serverに反映" "$actual"; else fail "${ENGINE}_指定version($VERSION)が実serverに反映" "$actual"; fi
  info "${ENGINE}_子コンテナ" "$(containers)"
  info "${ENGINE}_子コンテナのimage" "$(docker ps -q --filter label=floci_namespace=gwspike --filter label=io.floci.service=rds | xargs docker inspect --format '{{.Config.Image}}')"
}

databases() {
  local db
  for db in tenant_a tenant_b; do q $MASTER "$PW" "$(admin_db)" "create database $db"; done
  if [[ $ENGINE == postgres ]]; then
    q $MASTER "$PW" postgres "create user app_a password '$PW_A'; create user app_b password '$PW_B';
      grant all on database tenant_a to app_a; grant all on database tenant_b to app_b;"
    q $MASTER "$PW" tenant_a 'grant all on schema public to app_a'
    q $MASTER "$PW" tenant_b 'grant all on schema public to app_b'
  else
    q $MASTER "$PW" mysql "create user app_a@'%' identified by '$PW_A'; create user app_b@'%' identified by '$PW_B';
      grant all on tenant_a.* to app_a@'%'; grant all on tenant_b.* to app_b@'%';"
  fi
  pass "${ENGINE}_2DBとDB別userの作成" "tenant_a/app_a tenant_b/app_b"
}

migrate_sql() {
  if [[ $ENGINE == postgres ]]; then
    cat <<SQL
create table if not exists schema_migrations(version int primary key);
create table if not exists memo(id int primary key, body text not null);
alter table memo add column if not exists created_at timestamptz not null default now();
insert into memo(id, body) values (1, '日本語-$1') on conflict do nothing;
insert into schema_migrations values (1) on conflict do nothing;
SQL
  else
    cat <<SQL
set names utf8mb4;
create table if not exists schema_migrations(version int primary key);
create table if not exists memo(id int primary key, body varchar(100) not null) default charset=utf8mb4;
insert ignore into memo(id, body) values (1, '日本語-$1');
insert ignore into schema_migrations values (1);
SQL
  fi
}

migrations() {
  local n
  for n in 1 2; do
    migrate_sql tenant_a | sql app_a "$PW_A" tenant_a >/dev/null
    migrate_sql tenant_b | sql app_b "$PW_B" tenant_b >/dev/null
    pass "${ENGINE}_migration適用${n}回目" ok
  done
  expect_eq "${ENGINE}_再適用後の行数" 1 "$(q app_a "$PW_A" tenant_a 'select count(*) from memo')"
}

# app_b が tenant_a の表を書き換えられないことを確認する。引数は接続先 DB と表の名前。
write_denied() {
  local label=$1 db=$2 table=$3 stmt
  for stmt in "insert into $table(id, body) values (2, 'x')" "update $table set body='x' where id=1" "delete from $table where id=1"; do
    expect_ng "${ENGINE}_${label}app_bがtenant_aの表に${stmt%% *}" "permission denied for table|command denied" q app_b "$PW_B" "$db" "$stmt"
  done
  expect_eq "${ENGINE}_${label}拒否後のtenant_aのデータ" "1/日本語-tenant_a" \
    "$(q app_a "$PW_A" tenant_a 'select count(*) from memo')/$(q app_a "$PW_A" tenant_a 'select body from memo where id=1')"
}

isolation() {
  if [[ $ENGINE == postgres ]]; then
    info "postgres_REVOKE前_app_bがtenant_aに接続" "$(q app_b "$PW_B" tenant_a 'select current_database()' 2>&1 | tail -n2)"
    expect_ng "postgres_REVOKE前_app_bがtenant_aの表を読む" "permission denied" q app_b "$PW_B" tenant_a 'select * from memo'
    write_denied "REVOKE前_" tenant_a memo
    info "postgres_app_aから見えるDB名(pg_database)" "$(q app_a "$PW_A" tenant_a 'select datname from pg_database order by 1' 2>&1)"
    info "postgres_app_aから見えるuser名(pg_roles)" "$(q app_a "$PW_A" tenant_a "select rolname from pg_roles where rolname !~ '^pg_' order by 1" 2>&1)"
    q $MASTER "$PW" postgres 'revoke connect on database tenant_a from public; revoke connect on database tenant_b from public'
    expect_ng "postgres_REVOKE後_app_bがtenant_aに接続" "permission denied for database" q app_b "$PW_B" tenant_a 'select 1'
    expect_ng "postgres_REVOKE後_app_aがtenant_bに接続" "permission denied for database" q app_a "$PW_A" tenant_b 'select 1'
    info "postgres_app_aがpostgres_DBに接続(REVOKE対象外)" "$(q app_a "$PW_A" postgres 'select current_database()' 2>&1 | tail -n2)"
  else
    expect_ng "mysql_app_bがtenant_aに接続" "Access denied" q app_b "$PW_B" tenant_a 'select 1'
    expect_ng "mysql_app_bがtenant_aの表を読む" "denied" q app_b "$PW_B" tenant_b 'select * from tenant_a.memo'
    write_denied "" tenant_b tenant_a.memo
    info "mysql_app_bに見えるDB" "$(q app_b "$PW_B" tenant_b 'show databases')"
  fi
  expect_ng "${ENGINE}_誤ったpasswordの拒否" "authentication failed|Access denied" q app_a "wrong-$PW_A" tenant_a 'select 1'
}

# verify_full 接続先 : CA と host 名を検証して接続する。
verify_full() {
  client -v "$WORK/tmp/floci-ca.pem:/ca.pem:ro" -e PGPASSWORD="$PW" -e PGCONNECT_TIMEOUT=5 "$PG_IMAGE" \
    psql "$1 port=$PORT user=$MASTER dbname=postgres sslmode=verify-full sslrootcert=/ca.pem" -v ON_ERROR_STOP=1 -c '\conninfo'
}
# Floci の CA を渡して、証明書と host 名の検証が通るかを確認する。
tls_verify_full() {
  local ca="$WORK/tmp/floci-ca.pem" host
  curl -fsS "$ENDPOINT/_floci/ca.pem" -o "$ca"
  chmod 644 "$ca"
  for host in 127.0.0.1 localhost; do
    expect_ok "postgres_TLS_verify-full(host=$host)" verify_full "host=$host"
  done
  expect_ng "postgres_TLS_verify-full_host名が違えば拒否" "server certificate .*does not match" \
    verify_full "host=wrong.example.com hostaddr=127.0.0.1"
}

tls_and_limits() {
  local out ERR_PATTERN='FATAL|^ERROR|server closed|terminated'
  if [[ $ENGINE == postgres ]]; then
    for mode in require verify-ca; do
      out=$(client -e PGPASSWORD="$PW" "$PG_IMAGE" psql "host=127.0.0.1 port=$PORT user=$MASTER dbname=postgres sslmode=$mode" -c '\conninfo' 2>&1 || true)
      info "postgres_TLS_sslmode=$mode" "$(grep -iE 'ssl|error|fail' <<<"$out" | head -n3)"
    done
    tls_verify_full
    info "postgres_server側のssl状態" "$(q $MASTER "$PW" postgres 'show ssl')"
    info "postgres_max_connections" "$(q $MASTER "$PW" postgres 'show max_connections')"
    out=$(client -e PGPASSWORD="$PW" "$PG_IMAGE" sh -c "for i in \$(seq 1 110); do psql -h 127.0.0.1 -p $PORT -U $MASTER -d postgres -qAt -c 'select pg_sleep(15)' >/dev/null 2>/tmp/e\$i & done; wait; echo 失敗した接続=\$(grep -l -E \"$ERR_PATTERN\" /tmp/e* | wc -l); cat /tmp/e* | grep -E \"$ERR_PATTERN\" | sort | uniq -c" || true)
    info "postgres_同時110接続(失敗の内訳)" "${out:-全て成功}"
  else
    info "mysql_TLS_REQUIRED" "$(client -e MYSQL_PWD="$PW" "$MYSQL_IMAGE" mysql -h 127.0.0.1 -P "$PORT" -u $MASTER --ssl-mode=REQUIRED -e '\s' 2>&1 | grep -E '^SSL|ERROR')"
    info "mysql_server側のssl状態(proxyの後ろ)" "$(q $MASTER "$PW" mysql "show status like 'Ssl_cipher'")"
    info "mysql_max_connections" "$(q $MASTER "$PW" mysql 'select @@max_connections')"
    out=$(client -e MYSQL_PWD="$PW" "$MYSQL_IMAGE" sh -c "for i in \$(seq 1 110); do mysql -h 127.0.0.1 -P $PORT -u $MASTER -e 'select sleep(15)' >/dev/null 2>/tmp/e\$i & done; wait; echo 失敗した接続=\$(grep -l -E \"$ERR_PATTERN\" /tmp/e* | wc -l); cat /tmp/e* | grep -E \"$ERR_PATTERN\" | sort | uniq -c" || true)
    info "mysql_同時110接続(失敗の内訳)" "${out:-全て成功}"
  fi
  local c
  c=$(docker ps --filter label=io.floci.service=rds --filter label=floci_namespace=gwspike --format '{{.Names}}' | head -n1)
  info "${ENGINE}_メモリー_DBコンテナ" "$(docker stats --no-stream --format '{{.MemUsage}}' "$c")"
  info "${ENGINE}_メモリー_Floci" "$(docker stats --no-stream --format '{{.MemUsage}}' gwspike-floci)"
  info "${ENGINE}_free-m" "$(free -m | sed -n 2p)"
}

# verify ラベル: 両 DB のデータ、app user の接続、port
verify() {
  local s port a b
  s=$(now_ms)
  port=$(endpoint_port "$ID")
  expect_eq "${ENGINE}_$1_port維持" "$PORT" "$port"
  PORT=$port
  wait_db
  info "${ENGINE}_$1_接続確認ms" "$(($(now_ms) - s))"
  a=$(q app_a "$PW_A" tenant_a 'select body from memo where id=1' 2>&1 | tail -n1)
  b=$(q app_b "$PW_B" tenant_b 'select body from memo where id=1' 2>&1 | tail -n1)
  expect_eq "${ENGINE}_$1_データ維持" "日本語-tenant_a/日本語-tenant_b" "$a/$b"
  info "${ENGINE}_$1_コンテナ" "$(containers)"
}

restarts() {
  local s
  s=$(now_ms)
  compose restart >/dev/null 2>&1
  wait_api
  info "${ENGINE}_composeRestart_接続できるまで(restart実行から)" "$(poll "$s" connect_once)"
  verify composeRestart後
  compose down >/dev/null 2>&1 || info "${ENGINE}_compose_downの失敗" "exit $?"
  info "${ENGINE}_down後に残る子コンテナ" "$(containers)"
  info "${ENGINE}_down後のvolume" "$(docker volume ls -q --filter label=floci_namespace=gwspike)"
  s=$(now_ms)
  floci_up
  info "${ENGINE}_down_up_接続できるまで(up実行から)" "$(poll "$s" connect_once)"
  verify down_up後
  s=$(now_ms)
  awsl rds reboot-db-instance --db-instance-identifier "$ID" >/dev/null
  info "${ENGINE}_reboot応答ms" "$(($(now_ms) - s))"
  measure reboot "$s"
  verify reboot後
}

snapshot() {
  local orig=$ID s
  s=$(now_ms)
  awsl rds create-db-snapshot --db-instance-identifier "$ID" --db-snapshot-identifier "$ID-snap" >/dev/null
  info "${ENGINE}_snapshot作成" "$(poll "$s" snapshot_available "$ID-snap")"
  q app_a "$PW_A" tenant_a "delete from memo" >/dev/null
  q app_b "$PW_B" tenant_b "delete from memo" >/dev/null
  s=$(now_ms)
  awsl rds restore-db-instance-from-db-snapshot --db-instance-identifier "$ID-restored" --db-snapshot-identifier "$ID-snap" >/dev/null
  ID="$orig-restored"
  PORT=$(endpoint_port "$ID")
  measure "snapshot復元" "$s"
  verify snapshot復元
  awsl rds delete-db-instance --db-instance-identifier "$ID" --skip-final-snapshot >/dev/null
  ID=$orig
  awsl rds delete-db-snapshot --db-snapshot-identifier "$ID-snap" >/dev/null
}

run_engine() {
  ENGINE=$1 VERSION=$2 ID="spike-$1"
  start_probe
  section create
  # section は subshell なので、port はここで取り直す。
  PORT=$(endpoint_port "$ID")
  section databases
  section migrations
  section isolation
  section tls_and_limits
  PORT=$(endpoint_port "$ID")
  section restarts
  PORT=$(endpoint_port "$ID")
  section snapshot
  awsl rds delete-db-instance --db-instance-identifier "$ID" --skip-final-snapshot >/dev/null || fail "${ENGINE}_delete" "失敗"
  sleep 5
  info "${ENGINE}_削除後に残るコンテナとvolume" "$(containers) volumes=$(docker volume ls -q --filter label=floci_namespace=gwspike --filter label=io.floci.service=rds)"
}

run_engine postgres 17.4
run_engine mysql 8.4.4
docker rm -f -v gwspike-dbprobe >/dev/null
