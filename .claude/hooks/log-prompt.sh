#!/usr/bin/env bash
# UserPromptSubmit hook: 入力されたプロンプトの原文を docs/prompts.md に追記する。
# stdout は Claude のコンテキストに入るため、何も出力しない。
# exit 2 はプロンプトの送信を止めるため、失敗時は必ず exit 1 にする。
set -uo pipefail

log="${CLAUDE_PROJECT_DIR:?}/docs/prompts.md"
now="$(TZ=Asia/Tokyo date '+%Y-%m-%d %H:%M')"

# コードフェンスは、本文中のバッククォートの連続より長くする。
# サブエージェントの報告など、人が入力していないものは記録しない。
entry="$(jq -r --arg now "$now" '
  (.prompt // "")
  | gsub("</?pasted_content[^>]*>"; "")
  | gsub("^\\s+|\\s+$"; "")
  | select(. != "" and (test("^<(task-notification|agent-message)") | not))
  | ("`" * ([3, ([scan("`+") | length] | max // 0)] | max + 1)) as $fence
  | "\n## \($now)\n\n\($fence)text\n\(.)\n\($fence)"
')" || exit 1

[ -n "$entry" ] || exit 0

mkdir -p "$(dirname "$log")" || exit 1
{
  flock 9 || exit 1
  [ -s "$log" ] || printf '# プロンプト履歴\n\nClaude Code に入力したプロンプトの原文。時刻は日本時間。\n' >&9
  printf '%s\n' "$entry" >&9
} 9>>"$log" || exit 1
