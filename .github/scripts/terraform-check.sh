#!/usr/bin/env bash
# terraform の形式、validate、静的検査。terraform と trivy が PATH にあること。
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

# 静的検査の指摘を、行ごとの理由なしに消せる設定 file は使わせない
ignores=$(git ls-files -- ':(glob)**/.trivyignore*' ':(glob)**/trivy.yaml' ':(glob)**/trivy.yml')
if [[ -n "$ignores" ]]; then
  echo "error: trivy の設定 file は使えません。例外は対象の行に #trivy:ignore で書いてください" >&2
  echo "$ignores" >&2
  exit 1
fi

echo "== terraform fmt"
terraform fmt -check -recursive -diff infra

# root module は、commit 済みの .terraform.lock.hcl がある directory
mapfile -t tf_dirs < <(git ls-files 'infra/*.tf' | xargs -r -n1 dirname | sort -u)
mapfile -t roots < <(git ls-files 'infra/*.terraform.lock.hcl' | xargs -r -n1 dirname | sort -u)

for dir in "${tf_dirs[@]}"; do
  if [[ "$dir" =~ ^infra/envs/[^/]+$ && -z "$(git ls-files "$dir/.terraform.lock.hcl")" ]]; then
    echo "error: $dir に .terraform.lock.hcl がありません" >&2
    exit 1
  fi
done
if [[ ${#tf_dirs[@]} -gt 0 && ${#roots[@]} -eq 0 ]]; then
  echo "error: root module(.terraform.lock.hcl がある directory)がありません" >&2
  exit 1
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
declare -A used=()

for i in "${!roots[@]}"; do
  root=${roots[$i]}
  echo "== terraform validate: $root"
  # 手元の .terraform/ を書き換えないように、作業用の directory を使う
  export TF_DATA_DIR="$work/$i"
  terraform -chdir="$root" init -backend=false -input=false -lockfile=readonly
  terraform -chdir="$root" validate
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
# infra/spike は検証用で T-06 で削除するため、静的検査だけ除外する(path は infra からの相対)
trivy config --skip-check-update --skip-version-check --severity HIGH,CRITICAL --exit-code 1 \
  --skip-dirs spike infra
