#!/usr/bin/env bash
# 静的検査の指摘を、行ごとの理由なしに消せる trivy の設定 file が commit されていないことを確かめる。
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

ignores=$(git ls-files -- ':(glob)**/.trivyignore*' ':(glob)**/trivy.yaml' ':(glob)**/trivy.yml' \
  ':(glob)**/trivy-secret.yaml' ':(glob)**/trivy-secret.yml')
if [[ -n "$ignores" ]]; then
  echo "error: trivy の設定 file は使えません。例外は対象の行に #trivy:ignore で書いてください" >&2
  echo "$ignores" >&2
  exit 1
fi
