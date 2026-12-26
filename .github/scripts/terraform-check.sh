#!/usr/bin/env bash
# terraform の形式、validate、test(mock)、静的検査。terraform と trivy が PATH にあること。
# AWS には接続せず、plan / apply はしない。
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

# 手元の認証情報を使わせない
for name in $(compgen -e | grep '^AWS_' || true); do
  unset "$name"
done
export AWS_CONFIG_FILE=/dev/null
export AWS_SHARED_CREDENTIALS_FILE=/dev/null
export AWS_EC2_METADATA_DISABLED=true
export AWS_ACCESS_KEY_ID=test
export AWS_SECRET_ACCESS_KEY=test

.github/scripts/reject-trivy-config.sh

echo "== terraform fmt"
terraform fmt -check -recursive -diff infra

# root module は、commit 済みの .terraform.lock.hcl がある directory
mapfile -t tf_dirs < <(git ls-files 'infra/*.tf' | xargs -r -n1 dirname | sort -u)
mapfile -t roots < <(git ls-files 'infra/*.terraform.lock.hcl' | xargs -r -n1 dirname | sort -u)

for dir in "${tf_dirs[@]}"; do
  if [[ "$dir" =~ ^infra/(envs|bootstrap)/[^/]+$ && -z "$(git ls-files "$dir/.terraform.lock.hcl")" ]]; then
    echo "error: $dir に .terraform.lock.hcl がありません" >&2
    exit 1
  fi
done
if [[ ${#tf_dirs[@]} -gt 0 && ${#roots[@]} -eq 0 ]]; then
  echo "error: root module(.terraform.lock.hcl がある directory)がありません" >&2
  exit 1
fi

# test が実 AWS に接続しないように、すべての test file で provider を mock にする
# (commit 前の file も terraform test は読むので、git ls-files ではなく find を使う)
# root の tests/ の直下にない test file は実行されないので、失敗させる
while IFS= read -r file; do
  dir=$(dirname "$file")
  if [[ "$dir" != */tests ]] || ! grep -qxF "${dir%/tests}" < <(printf '%s\n' "${roots[@]}"); then
    echo "error: $file は root module の tests/ の直下に置いてください" >&2
    exit 1
  fi
  if [[ "$file" == *.json ]] ||
    ! grep -Eq '^[[:space:]]*mock_provider[[:space:]]+"aws"' "$file" ||
    grep -Eq '^[[:space:]]*provider[[:space:]]+"?aws"?' "$file"; then
    echo "error: $file は mock_provider \"aws\" を使い、provider \"aws\" を書かないでください" >&2
    exit 1
  fi
done < <(find infra -name .terraform -prune -o \( -name '*.tftest.hcl' -o -name '*.tftest.json' \) -print)

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
declare -A used=()
# aws provider は大きいので、root ごとに取得し直さない
export TF_PLUGIN_CACHE_DIR="$work/plugin-cache"
mkdir "$TF_PLUGIN_CACHE_DIR"

for i in "${!roots[@]}"; do
  root=${roots[$i]}
  echo "== terraform validate: $root"
  # 手元の .terraform/ を書き換えないように、作業用の directory を使う
  export TF_DATA_DIR="$work/$i"
  terraform -chdir="$root" init -backend=false -input=false -lockfile=readonly
  terraform -chdir="$root" validate
  if compgen -G "$root/tests/*.tftest.hcl" >/dev/null; then
    echo "== terraform test: $root"
    terraform -chdir="$root" test
  fi
  used[$root]=1
  modules="$TF_DATA_DIR/modules/modules.json"
  if [[ -f "$modules" ]]; then
    while IFS= read -r dir; do
      used[$(cd "$root" && realpath -m --relative-to="$OLDPWD" "$dir")]=1
    done < <(jq -r '.Modules[].Dir' "$modules")
  fi
done

for dir in "${tf_dirs[@]}"; do
  if [[ -z "${used[$dir]:-}" ]]; then
    echo "::warning::$dir はどの root module からも使われていないので、validate していません"
  fi
done

echo "== trivy config"
trivy config --skip-check-update --skip-version-check --severity HIGH,CRITICAL --exit-code 1 infra
