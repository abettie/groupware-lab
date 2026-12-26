#!/usr/bin/env bash
# 秘密情報の検出。gitleaks が PATH にあること。
# log は公開されるので、検出した値は必ず伏せる(--redact)。
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

if [[ "$(git rev-parse --is-shallow-repository)" != "false" ]]; then
  echo "error: shallow clone では履歴を見落とすので、全履歴を取得してください" >&2
  exit 1
fi

# 検査を黙って外せる .gitleaksignore は使わせない
if [[ -n "$(git ls-files -- .gitleaksignore '*/.gitleaksignore')" ]]; then
  echo "error: .gitleaksignore は使えません。例外は .gitleaks.toml に書いてください" >&2
  exit 1
fi

# inline の gitleaks:allow は無効にする。例外は .gitleaks.toml に理由を付けて書く。
options=(--config "$PWD/.gitleaks.toml" --redact --no-banner --ignore-gitleaks-allow --verbose)
failed=0

# HEAD の履歴だけを見る。ほかの branch の値で、無関係な PR を止めないため
echo "== commit の履歴"
gitleaks git . --log-opts="--full-history HEAD" "${options[@]}" || failed=1

# merge commit で加えた内容は履歴の差分に出ないので、現在の file も検査する
echo "== 現在の file"
tree=$(mktemp -d)
trap 'rm -rf "$tree"' EXIT
git archive HEAD | tar -x -C "$tree"
(cd "$tree" && gitleaks dir . "${options[@]}") || failed=1

exit "$failed"
