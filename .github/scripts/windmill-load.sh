#!/usr/bin/env bash
# Show that a busy Windmill does not slow the chat, which shares its server (D-675). It times the
# app's service from outside, starts more heavy made-up jobs at once than Windmill's two workers
# take, times the service again while they run, and prints both. A job takes 320 MB, as much as the
# largest real one in December, and keeps a core busy for half a minute. It touches nothing of Foreman's: the
# jobs only fill and hash memory.
#
# It fails when a request fails, when the slowest of 20 requests takes over 300 ms longer than
# before, when a job fails or when a service restarts. The log shows times and counts only.
#
# Settings, from the environment: WINDMILL_ADMIN_PASSWORD, WINDMILL_WORKSPACE, CHAT_URL (a route
# of the app's service that needs no session).
set -euo pipefail
: "${WINDMILL_ADMIN_PASSWORD:?is not set in the platform environment}"
: "${WINDMILL_WORKSPACE:?}" "${CHAT_URL:?}"
jobs=6
slower_by_at_most=300

# shellcheck source=.github/scripts/windmill-admin.sh
source "$(dirname "${BASH_SOURCE[0]}")/windmill-admin.sh"
sign_in "$WINDMILL_ADMIN_PASSWORD" || fail "WINDMILL_ADMIN_PASSWORD does not sign in."
own="/w/$WINDMILL_WORKSPACE"

# time_chat <file>: adds one request's milliseconds to the file, or 99999 when it fails.
time_chat() {
  local answer
  answer="$(curl --silent --max-time 20 --output /dev/null --write-out '%{http_code} %{time_total}' "$CHAT_URL" || true)"
  awk '{ if ($1 ~ /^(200|401)$/) printf "%d\n", $2 * 1000; else print 99999 }' <<<"${answer:-000 0}" >>"$1"
}
# at <percent> <file>: the time that this share of the requests stayed within.
at() {
  sort -n "$2" | awk -v p="$1" '{ t[NR] = $1 } END { i = int((NR * p + 99) / 100); print t[i < 1 ? 1 : i] }'
}
restarts() {
  kubectl get pods --all-namespaces --output json | jq '[.items[]
    | select(.metadata.namespace == "foreman-platform" or .metadata.namespace == "foreman-windmill")
    | ((.status.initContainerStatuses // []) + (.status.containerStatuses // []))[].restartCount] | add // 0'
}

restarts_before="$(restarts)"
for _ in $(seq 40); do
  time_chat "$work/before"
  sleep 0.5
done

job='//nodejs
import { createHash } from "node:crypto";
export async function main() {
  const held = Buffer.alloc(320 * 1024 * 1024, 7);
  const end = Date.now() + 30000;
  let rounds = 0;
  while (Date.now() < end) {
    createHash("sha256").update(held.subarray(0, 16 * 1024 * 1024)).digest();
    rounds++;
  }
  return rounds;
}'
ids=()
for _ in $(seq "$jobs"); do
  must "start a job" POST "$own/jobs/run/preview" "$(jq -cn --arg content "$job" '{content: $content, language: "bun", args: {}}')"
  ids+=("$(<"$work/answer")")
done

# Time the service until every job has ended, for at most eight minutes.
most=0 waiting=1 started="$SECONDS"
while [ "$waiting" -gt 0 ] && [ $((SECONDS - started)) -lt 480 ]; do
  for _ in $(seq 10); do
    time_chat "$work/during"
    sleep 0.3
  done
  waiting=0 running=0
  for id in "${ids[@]}"; do
    must "read a job" GET "$own/jobs_u/get/$id?no_logs=true"
    case "$(jq -r 'if .type == "CompletedJob" then "ended" elif .running then "running" else "waiting" end' "$work/answer")" in
      running) running=$((running + 1)) waiting=$((waiting + 1)) ;;
      waiting) waiting=$((waiting + 1)) ;;
    esac
  done
  if [ "$running" -gt "$most" ]; then most="$running"; fi
done

good=0 peak=0
for id in "${ids[@]}"; do
  must "read a job" GET "$own/jobs_u/get/$id?no_logs=true"
  if [ "$(jq -r '.success // false' "$work/answer")" = "true" ]; then good=$((good + 1)); fi
  mib="$(jq -r '((.mem_peak // 0) / 1024) | floor' "$work/answer")"
  if [ "$mib" -gt "$peak" ]; then peak="$mib"; fi
done
new_restarts=$(($(restarts) - restarts_before))
must "end this session" POST /auth/logout

echo
echo "### The chat while Windmill is busy (D-675)"
echo
echo "| | Before | While busy |"
echo "| --- | --- | --- |"
echo "| requests | $(wc -l <"$work/before") | $(wc -l <"$work/during") |"
echo "| half answered within, ms | $(at 50 "$work/before") | $(at 50 "$work/during") |"
echo "| 19 of 20 answered within, ms | $(at 95 "$work/before") | $(at 95 "$work/during") |"
echo
echo "$good of $jobs made-up jobs succeeded, at most $most at once, each with up to $peak MiB. New restarts: $new_restarts."

if grep -qx 99999 "$work/before" "$work/during"; then fail "The app's service did not answer every request."; fi
[ "$(at 95 "$work/during")" -le $(($(at 95 "$work/before") + slower_by_at_most)) ] || fail "The chat got slower while Windmill was busy."
[ "$good" -eq "$jobs" ] || fail "Not every made-up job succeeded."
[ "$new_restarts" -eq 0 ] || fail "A service restarted during the test."
