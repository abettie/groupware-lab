#!/usr/bin/env bash
# build 済みの image の中身と、起動、停止を確かめる(docs/design/detail/container.md)。
# docker と curl があること。build はしない。
# 使い方: image-check.sh <image>
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "使い方: $0 <image>" >&2
  exit 2
fi
image=$1
prefix="image-check-$$-$RANDOM"
work=$(mktemp -d)
containers=()
failed=0

# 作ったコンテナは、成功しても失敗しても消す
trap '
  if [[ ${#containers[@]} -gt 0 ]]; then
    timeout 60 docker rm -f -v "${containers[@]}" >/dev/null 2>&1 || true
  fi
  rm -rf "$work"
' EXIT

report() { # <名前> <問題の内容。空なら成功>
  if [[ -z "$2" ]]; then
    echo "PASS $1"
  else
    echo "FAIL $1"
    printf '%s\n' "$2" | sed -n '1,20s/^/  /p'
    failed=1
  fi
}

# docker run の client はまれに戻らないので、前面では実行しない
start() { # <名前> <docker run の引数...>
  local name="$prefix-$1"
  shift
  containers+=("$name")
  timeout 60 docker run -d --name "$name" "$@" >/dev/null
}

wait_exit() { # <名前>。終了 code を出力する
  timeout 60 docker wait "$prefix-$1" || echo timeout
}

logs() { timeout 30 docker logs "$prefix-$1" 2>&1; }

# ECS の task の制限(read-only、capability なし)に、no-new-privileges を足して動かす
hardened=(--read-only --cap-drop ALL --security-opt no-new-privileges)

# --- image の中身 ---

containers+=("$prefix-files")
timeout 60 docker create --name "$prefix-files" "$image" >/dev/null
timeout 120 docker export "$prefix-files" | tar -tf - >"$work/files"
grep -q '^app/apps/server/src/entry/api\.ts$' "$work/files" || {
  echo "error: アプリの file が見つかりません" >&2
  exit 1
}

matches() { grep -E "$1" || true; }

# image のどこにもあってはいけないもの。OS の CA 証明書(etc/ssl の *.pem)は対象にしない
secrets='(^|/)(\.env[^/]*|\.git|\.claude)(/|$)|(^|/)\.npmrc$|\.tfstate[^/]*$|\.key$|(^|/)(id_rsa[^/]*|privkey\.pem)$'
report "秘密情報の file がない" "$(matches "$secrets" <"$work/files")"

# アプリの directory は厳しく調べる。依存 package 自身の test などは対象にしない
extras='(^|/)(docs|infra|tests?|gallery)(/|$)|\.test\.tsx?$|\.pem$|\.map$'
report "アプリに不要な file がない" \
  "$(matches '^app/' <"$work/files" | grep -v '^app/node_modules/' | sed 's#^app/##' | matches "$extras")"

managers='(^|/)node_modules/(npm|corepack|yarn)/|(^|/)bin/(npm|npx|corepack|yarn|yarnpkg)$|^opt/yarn'
report "package manager がない" "$(matches "$managers" <"$work/files")"

user=$(timeout 30 docker image inspect -f '{{.Config.User}}' "$image")
start id "${hardened[@]}" "$image" id -u
code=$(wait_exit id)
uid=$(logs id)
problem=""
[[ "$code" == 0 && "$uid" != 0 && -n "$user" && "$user" != root && "$user" != 0 ]] ||
  problem="user=$user uid=$uid"
report "root でない user で動く" "$problem"

# read-only を指定せずに、権限だけで書き込めないことを確かめる
start writable "$image" find /app -exec test -w {} ';' -print
code=$(wait_exit writable)
problem=$(logs writable)
[[ "$code" == 0 ]] || problem="確認に失敗しました: $code $problem"
report "アプリの directory に書き込めない" "$problem"

names='[A-Za-z0-9_]*(TOKEN|PASSWORD|PASSWD|SECRET|CREDENTIAL|PRIVATE_KEY|API_?KEY|ACCESS_KEY)[A-Za-z0-9_]*'
timeout 30 docker image inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$image" >"$work/env"
timeout 30 docker history --no-trunc --format '{{.CreatedBy}}' "$image" >"$work/history"
# ENV は、増やしたら気づけるように、名前の一覧にあるものだけを許す
allowed_env='PATH|NODE_VERSION|YARN_VERSION|NODE_ENV|HOST|PORT|WEB_DIST_DIR'
report "ENV は決めた名前だけ" \
  "$(cut -d= -f1 "$work/env" | grep -vxE "$allowed_env|" || true)"
report "build の履歴に秘密情報らしい代入がない" \
  "$(grep -ioE "(^|[[:space:]])$names=" "$work/history" || true)"

# --- 起動 ---

address() { # <名前>
  timeout 30 docker port "$prefix-$1" 3000/tcp | head -n 1
}

request() { curl -ksS --max-time 10 "$@"; }

wait_health() { # <URL>
  local i
  for ((i = 0; i < 60; i++)); do
    [[ "$(request "$1/api/health" 2>/dev/null || true)" == '{"status":"ok"}' ]] && return 0
    sleep 0.5
  done
  return 1
}

# 起動に必要な設定。ダミーの値と、届かない接続先を渡す(health check は DB を使わない)
api_env=(-e AWS_REGION=ap-northeast-1 -e AWS_ENDPOINT_URL=http://127.0.0.1:1
  -e DB_HOST=127.0.0.1 -e DB_PORT=1 -e DB_CA=dummy
  -e FILES_BUCKET=image-check -e S3_PUBLIC_ENDPOINT_URL=http://127.0.0.1:1)

check_api() { # <名前> <scheme> <docker run の引数...>
  local name=$1 scheme=$2 url problem=""
  shift 2
  start "$name" "${hardened[@]}" -p 127.0.0.1::3000 "${api_env[@]}" "$@" "$image"
  url="$scheme://$(address "$name")"
  if ! wait_health "$url"; then
    problem="health check が成功しません: $(logs "$name")"
  elif ! grep -qi '^content-security-policy:' <<<"$(request -D - -o /dev/null "$url/" || true)"; then
    problem="/ に CSP の header がありません"
  elif ! grep -qi '<!doctype html>' <<<"$(request "$url/deep/link" || true)"; then
    problem="深い link が画面を返しません"
  fi
  report "read-only で API が $scheme で応答する" "$problem"
}

# docker stop の後の終了 code が、期待どおりであることを確かめる
check_stop() { # <名前> <説明>
  local code problem=""
  timeout 60 docker stop -t 30 "$prefix-$1" >/dev/null
  code=$(wait_exit "$1")
  [[ "$code" == 0 ]] || problem="終了 code $code: $(logs "$1")"
  report "$2" "$problem"
}

check_api api https
check_stop api "API は SIGTERM で終了 code 0"
check_api api-http http -e API_TLS=off

# 数秒かかる応答の途中で止めても、応答が最後まで返る(image の停止の処理を PID 1 で使う)
slow="
import { startServer } from '/app/apps/server/src/platform/http/server.ts';
import { waitForStopSignal } from '/app/apps/server/src/entry/lifecycle.ts';
const app = {
  fetch: async () => {
    console.log('received');
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return new Response('done');
  },
};
const stopped = waitForStopSignal();
const server = await startServer({ app, host: '0.0.0.0', port: 3000, tls: true });
console.log('listening');
await stopped;
const { forced } = await server.close();
process.exitCode = forced ? 1 : 0;
"
start slow "${hardened[@]}" -p 127.0.0.1::3000 "$image" node --input-type=module -e "$slow"
for ((i = 0; i < 60; i++)); do
  grep -q '^listening$' <<<"$(logs slow)" && break
  sleep 0.5
done
url="https://$(address slow)"
request -o "$work/slow" "$url/" &
client=$!
for ((i = 0; i < 60; i++)); do
  grep -q '^received$' <<<"$(logs slow)" && break
  sleep 0.1
done
timeout 60 docker stop -t 30 "$prefix-slow" >/dev/null
problem=""
wait "$client" || problem="request が失敗しました"
[[ "$(cat "$work/slow" 2>/dev/null)" == 'done' ]] || problem+=" 応答が最後まで返りません"
code=$(wait_exit slow)
[[ "$code" == 0 ]] || problem+=" 終了 code $code: $(logs slow)"
report "進行中の request を待って終了する" "$problem"

# どこにも届かない偽の local の設定。DB に接続できなくても、動き続けることを確かめる
unreachable=(
  -e DB_HOST=127.0.0.1 -e DB_PORT=1 -e DB_CA=dummy
  -e AWS_REGION=ap-northeast-1 -e AWS_ENDPOINT_URL=http://127.0.0.1:1
  -e AWS_ACCESS_KEY_ID=test -e AWS_SECRET_ACCESS_KEY=test
  -e MAIL_FROM=no-reply@example.com -e APP_ORIGIN=http://127.0.0.1:1
  -e FILES_BUCKET=image-check
)
start worker "${hardened[@]}" "${unreachable[@]}" "$image" node apps/server/src/entry/worker.ts
for ((i = 0; i < 60; i++)); do
  grep -q '"event":"job_refresh_failed"' <<<"$(logs worker)" && break
  sleep 0.5
done
problem=""
grep -q '"event":"job_refresh_failed"' <<<"$(logs worker)" &&
  [[ "$(timeout 30 docker inspect -f '{{.State.Running}}' "$prefix-worker")" == true ]] ||
  problem="動き続けていません: $(logs worker)"
report "worker は DB に届かなくても動き続ける" "$problem"
check_stop worker "worker は SIGTERM で終了 code 0"

start ops "${hardened[@]}" "$image" node apps/server/src/entry/ops.ts
code=$(wait_exit ops)
problem=""
output=$(logs ops)
[[ "$code" == 1 && "$output" == *使い方* ]] || problem="終了 code $code: $output"
report "ops は command がなければ終了 code 1" "$problem"

exit "$failed"
