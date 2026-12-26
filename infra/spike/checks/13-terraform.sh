#!/usr/bin/env bash
# terraform: apply、再 plan の差分、destroy。
CHECK_NAME=13-terraform
source "$(dirname "$0")/../lib.sh"
TF_DIR="$SPIKE_DIR/terraform"
PLAN="$WORK/replan.tfplan"
"$SPIKE_DIR/cleanup.sh" >/dev/null
rm -f -- "$WORK/terraform.tfstate" "$WORK/terraform.tfstate.backup"
floci_up
preflight
for host in "${S3CONTROL_HOSTS[@]}"; do info "loopbackの確認" "$(require_loopback "$host")"; done
expect_ng "guard_外部のhost名(example.com)で中断" "loopback でない address" require_loopback example.com
expect_ng "guard_解決できないhost名で中断" "名前解決できません" require_loopback no-such-host.invalid

run_tf() { tf -chdir="$TF_DIR" "$@" -no-color; }
step() {
  local name="$1" s out rc=0
  shift
  s=$(now_ms)
  out=$(run_tf "$@" 2>&1) || rc=$?
  printf '%s\n' "$out"
  if [[ $rc -eq 0 ]]; then
    pass "$name" "$(($(now_ms) - s))ms $(grep -E 'complete!|Success!|No changes' <<<"$out" | tail -n1)"
  else
    fail "$name" "$(grep -A4 -E '^Error' <<<"$out" | head -n 12)"
  fi
}

replan() {
  local rc=0
  run_tf plan -input=false -detailed-exitcode -out="$PLAN" || rc=$?
  case $rc in
    0) pass "再planで差分なし" "No changes" ;;
    2)
      fail "再planで差分なし" "差分あり"
      tf -chdir="$TF_DIR" show -json "$PLAN" | jq -r '.resource_changes[] | select(.change.actions != ["no-op"]) |
        .change as $c | "\(.address) \($c.actions | join("+")) " +
        ([($c.before // {} | keys[]) as $k | select($c.before[$k] != $c.after[$k]) | $k] | join(","))' |
        while read -r line; do info "差分" "$line"; done
      ;;
    *) fail "再planで差分なし" "plan が失敗 (exit $rc)" ;;
  esac
}

step "terraform_init" init -input=false
if run_tf fmt -check -recursive; then pass "terraform_fmt" ok; else fail "terraform_fmt" "差分あり"; fi
step "terraform_validate" validate
step "terraform_apply" apply -input=false -auto-approve
info "apply後のメモリー" "$(docker stats --no-stream --format '{{.Name}}={{.MemUsage}};' | tr '\n' ' ')"
info "apply後のfree-m" "$(free -m | sed -n 2p)"
replan
# 差分が残る資源は、もう一度 apply して解消するかを見る。
step "terraform_2回目のapply" apply -input=false -auto-approve
replan
step "terraform_destroy" destroy -input=false -auto-approve
sleep 5
info "destroy後に残るstateの資源" "$(tf -chdir="$TF_DIR" state list | tr '\n' ' ')"
info "destroy後に残る子コンテナ" "$(docker ps -a --filter label=floci_namespace=gwspike --format '{{.Names}};' | tr '\n' ' ')"
