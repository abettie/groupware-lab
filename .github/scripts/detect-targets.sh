#!/usr/bin/env bash
# 検査の対象があるかを判定し、terraform=true|false と db=true|false を出力する。
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
output=${GITHUB_OUTPUT:-/dev/stdout}
summary=${GITHUB_STEP_SUMMARY:-/dev/null}

skip() {
  echo "::notice::$1: 対象がないため検査していない"
  echo "- $1: 対象がないため検査していない" >>"$summary"
}

outside=$(git ls-files '*.tf' ':!infra')
if [[ -n "$outside" ]]; then
  echo "error: infra/ の外に .tf があります(検査の対象外になります)" >&2
  echo "$outside" >&2
  exit 1
fi

# fmt と対象の判定は .tf を前提にしているので、JSON 形式は使わない
json=$(git ls-files '*.tf.json')
if [[ -n "$json" ]]; then
  echo "error: *.tf.json は使えません" >&2
  echo "$json" >&2
  exit 1
fi

if [[ -n "$(git ls-files 'infra/*.tf' 'infra/**/*.tf')" ]]; then
  terraform=true
else
  terraform=false
  skip terraform
fi

has_script=$(jq -r '.scripts | has("test:db")' package.json)
if [[ "$has_script" == "true" ]]; then
  db=true
elif [[ -n "$(git ls-files apps/server/test)" ]]; then
  echo "error: apps/server/test/ に file があるのに、package.json に test:db がありません" >&2
  exit 1
else
  db=false
  skip db-test
fi

printf 'terraform=%s\ndb=%s\n' "$terraform" "$db" >>"$output"
