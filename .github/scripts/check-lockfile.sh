#!/usr/bin/env bash
# package-lock.json の取得元と hash を検査する。jq が PATH にあること。
# 使い方: check-lockfile.sh [lockfile の path]
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
lockfile=${1:-package-lock.json}

# npm は package-lock.json より npm-shrinkwrap.json を優先するので、置かせない
if [[ -n "$(git ls-files -- npm-shrinkwrap.json '*/npm-shrinkwrap.json')" ]]; then
  echo "error: npm-shrinkwrap.json は使えません" >&2
  exit 1
fi

if ! jq -e '.lockfileVersion == 3' "$lockfile" >/dev/null; then
  echo "error: lockfileVersion が 3 ではありません" >&2
  exit 1
fi

count=$(jq '[.packages | keys[] | select(contains("node_modules/"))] | length' "$lockfile")
if [[ "$count" -eq 0 ]]; then
  echo "error: 検査する package がありません" >&2
  exit 1
fi

violations=$(jq -r '
  "https://registry.npmjs.org/" as $registry
  | .packages
  | to_entries[]
  | select(.key | contains("node_modules/"))
  | .key as $key
  | .value as $v
  | ($key | split("node_modules/") | last) as $name
  | if $v.link == true then
      if ($v.resolved // "" | test("^(apps|packages)/[A-Za-z0-9_-][A-Za-z0-9._-]*$")) then empty
      else "\($key): link の先が apps/ か packages/ ではありません" end
    else
      (if $v | has("name") then "\($key): 別名の install です" else empty end),
      # 親の tarball に含まれる package は resolved を持たないので、取得元と hash は親で確認する
      if $v.inBundle == true and ($v | has("resolved") | not) then empty
      else
        ($v.resolved // "") as $url
        | (if $url | startswith($registry) then empty
           else "\($key): 取得元が registry.npmjs.org ではありません" end),
          (if $v.integrity // "" | startswith("sha512-") then empty
           else "\($key): sha512 の integrity がありません" end),
          # "/-/" の後は file 名だけを許し、別の package を指す path を書けないようにする
          (if ($url | startswith($registry + $name + "/-/"))
              and ($url | ltrimstr($registry + $name + "/-/") | test("^[A-Za-z0-9._+-]+\\.tgz$"))
           then empty
           else "\($key): package 名と取得元の URL が一致しません" end)
      end
    end
' "$lockfile")

if [[ -n "$violations" ]]; then
  echo "lockfile の違反:" >&2
  echo "$violations" >&2
  exit 1
fi
echo "lockfile の検査: ${count} 件、違反なし"
