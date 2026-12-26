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

# HEAD の履歴だけを見る。ほかの branch の値で、無関係な PR を止めないため。
# -m は merge commit の差分も出す。--text は .gitattributes で差分を隠せないようにする。
echo "== commit の履歴"
gitleaks git . --log-opts="--full-history -m --text HEAD" "${options[@]}" || failed=1

echo "== commit message"
git log --format=%B HEAD | gitleaks stdin "${options[@]}" || failed=1

# git archive は export-ignore の file を落とすので、index から展開する。
# gitleaks dir は symlink をたどらないので、tree の外は読まない。
echo "== 現在の file"
tree=$(mktemp -d)
trap 'rm -rf "$tree"' EXIT
git checkout-index -a --prefix="$tree/" || failed=1

# gitleaks が既定で読まない file を、読める形にして加える。
# 展開先がすでにあると、symlink を通じて外に書く恐れがあるので失敗にする。
while IFS= read -r -d '' file; do
  if ! { mkdir "$file.d" && unzip -qq -P '' "$file" -d "$file.d" </dev/null; }; then
    echo "error: 展開できません: ${file#"$tree/"}" >&2
    failed=1
  fi
done < <(find "$tree" -type f -iname '*.xlsx' -print0)
while IFS= read -r -d '' file; do
  if [[ -e "$file.scan-copy" || -L "$file.scan-copy" ]] || ! cp "$file" "$file.scan-copy"; then
    echo "error: 検査用の copy を作れません: ${file#"$tree/"}" >&2
    failed=1
  fi
done < <(find "$tree" -type f -name package-lock.json -print0)

# zip の中の mode で読めない file があると、gitleaks は黙って飛ばす
chmod -R u+rwX "$tree"
(cd "$tree" && gitleaks dir . "${options[@]}") || failed=1

exit "$failed"
