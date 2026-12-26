#!/usr/bin/env bash
# 検査ツールを取得し、sha256 を照合してから実行 file だけを置く(linux x86_64 専用)。
# version を上げるときは URL と sha256 を一緒に直す(Dependabot の対象外)。
# 使い方: install-tool.sh <tool> <install 先 directory>
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "使い方: $0 <gitleaks|actionlint|trivy|zizmor|terraform> <install 先>" >&2
  exit 2
fi
tool=$1
dest=$2

if [[ "$(uname -s)-$(uname -m)" != "Linux-x86_64" ]]; then
  echo "error: linux x86_64 専用です" >&2
  exit 1
fi

case $tool in
  gitleaks)
    url=https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz
    sha256=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
    ;;
  actionlint)
    url=https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz
    sha256=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8
    ;;
  trivy)
    url=https://github.com/aquasecurity/trivy/releases/download/v0.77.0/trivy_0.77.0_Linux-64bit.tar.gz
    sha256=c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6
    ;;
  zizmor)
    url=https://github.com/zizmorcore/zizmor/releases/download/v1.33.1/zizmor-x86_64-unknown-linux-gnu.tar.gz
    sha256=3e6a301c7a820a2501915f5a9de8c0486da82bdec7965f068477538a98743d43
    ;;
  terraform)
    url=https://releases.hashicorp.com/terraform/1.14.6/terraform_1.14.6_linux_amd64.zip
    sha256=364c6ee08b0cb8fcbb28a115aacb2aa48e88abc56c149170bd65c2f75d98ea8d
    ;;
  *)
    echo "error: 未対応のツールです: $tool" >&2
    exit 2
    ;;
esac
file=${url##*/}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/out"

curl -fsSL --retry 3 --proto '=https' -o "$work/$file" "$url"
echo "$sha256  $work/$file" | sha256sum --check --strict -

case $file in
  *.zip) unzip -q "$work/$file" "$tool" -d "$work/out" ;;
  *) tar -xzf "$work/$file" -C "$work/out" "$tool" ;;
esac
mkdir -p "$dest"
install -m 755 "$work/out/$tool" "$dest/$tool"
echo "$tool を $dest に置きました"
