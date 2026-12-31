#!/usr/bin/env bash
# Check that Foreman's own Windmill works (ADR 0136): its pod is up, Windmill's server and its
# workers reach their database, and the disk has room. Prints a table for the job summary, and
# exits 1 if an answer is not the expected one.
#
# The repository is public, so it prints counts, sizes and Kubernetes' own reason words only:
# never a pod's log, a node's address or a row of the database.
set -euo pipefail
namespace="foreman-windmill"
workers=2
max_disk_percent=80
failures=0

row() {
  local check="$1" want="$2" got="$3" mark="$4"
  if [ "$mark" != "ok" ]; then
    failures=$((failures + 1))
    mark="**FAILED**"
  fi
  printf '| %s | %s | %s | %s |\n' "$check" "$want" "$got" "$mark"
}

in_database() {
  kubectl exec deployment/windmill -n "$namespace" --container postgres -- "$@" 2>/dev/null || true
}

echo
echo "### Windmill (ADR 0136)"
echo
echo "| Check | Expected | Answer | |"
echo "| --- | --- | --- | --- |"

if ! kubectl rollout status deployment/windmill -n "$namespace" --timeout=300s >/dev/null 2>&1; then
  row "the pod is ready" "yes" "no" "bad"
  echo
  echo "Each container's state:"
  echo
  kubectl get pods -n "$namespace" --output json | jq -r '.items[].status
    | "- pod: \(.phase) \([.conditions[]? | select(.status != "True") | .reason // empty] | unique | join(", "))",
      ((.initContainerStatuses // []) + (.containerStatuses // []) | .[]
        | "- \(.name): \(.state | to_entries[0] | "\(.key) \(.value.reason // "") \(.value.exitCode // "")"), restarts \(.restartCount), last exit \(.lastState.terminated.reason // "none") \(.lastState.terminated.exitCode // "")")'
  exit 1
fi
row "the pod is ready" "yes" "yes" "ok"

# A new worker writes its first sign of life within seconds of its start.
alive="" waited=0
while [ "$waited" -lt 60 ]; do
  alive="$(in_database psql -X -At --username windmill --command \
    "select count(*) from worker_ping where ping_at > now() - interval '1 minute'")"
  if [[ "$alive" =~ ^[0-9]+$ ]] && [ "$alive" -ge "$workers" ]; then break; fi
  sleep 5
  waited=$((waited + 5))
done
if [[ "$alive" =~ ^[0-9]+$ ]] && [ "$alive" -ge "$workers" ]; then
  row "workers that answered in the last minute" "$workers or more" "$alive" "ok"
else
  row "workers that answered in the last minute" "$workers or more" "${alive:-no answer}" "bad"
fi

used="$(in_database df --output=pcent /var/lib/postgresql | tr -dc '0-9')"
if [[ "$used" =~ ^[0-9]+$ ]] && [ "$used" -le "$max_disk_percent" ]; then
  row "the disk in use" "at most $max_disk_percent%" "$used%" "ok"
else
  row "the disk in use" "at most $max_disk_percent%" "$([ -n "$used" ] && echo "$used%" || echo "no answer")" "bad"
fi

[ "$failures" -eq 0 ]
