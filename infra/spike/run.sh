#!/usr/bin/env bash
# 引数なしで全検証を順番に、引数(例: 02 07-ecs)で個別に実行する。
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p .work/results

checks=()
if [[ $# -eq 0 ]]; then
  checks=(checks/*.sh)
else
  for arg in "$@"; do
    found=(checks/"$arg"*.sh)
    [[ -f "${found[0]}" ]] || { echo "該当する検証がありません: $arg" >&2; exit 2; }
    checks+=("${found[@]}")
  done
fi

for c in "${checks[@]}"; do
  name=$(basename "$c" .sh)
  echo "=== $name"
  "$c" >".work/results/$name.log" 2>&1 || echo "異常終了: .work/results/$name.log"
  cat ".work/results/$name.tsv" 2>/dev/null || true
done

echo "=== 集計(判定ごとの件数)"
cat .work/results/*.tsv | cut -f1 | sort | uniq -c
echo "後片付けは ./cleanup.sh"
