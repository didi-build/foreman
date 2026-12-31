#!/usr/bin/env bash
# What the platform's server has and what each service on it really uses (D-675): the chat and
# Foreman's own Windmill share it. Prints two tables for the job summary. The numbers come from the
# server's own kubelet. The repository is public, so it names services only, never a server.
set -euo pipefail

node="$(kubectl get nodes --selector foreman/pool=platform --output json | jq -r '.items[0].metadata.name // ""')"
[ -n "$node" ] || { echo "::error::There is no platform server." >&2; exit 1; }
allocatable="$(kubectl get node "$node" --output json | jq -c '.status.allocatable')"
pods="$(kubectl get pods --all-namespaces --field-selector "spec.nodeName=$node,status.phase!=Succeeded,status.phase!=Failed" --output json)"
summary="$(kubectl get --raw "/api/v1/nodes/$node/proxy/stats/summary")"

# Through standard input: the real cluster's answers are too long for an argument.
jq -rs '
  . as [$allocatable, $pods, $summary]
  | def mib: if . == null then 0
    elif test("Ki$") then (rtrimstr("Ki") | tonumber / 1024)
    elif test("Mi$") then (rtrimstr("Mi") | tonumber)
    elif test("Gi$") then (rtrimstr("Gi") | tonumber * 1024)
    elif test("M$") then (rtrimstr("M") | tonumber / 1.048576)
    else (tonumber / 1048576) end;
  def millicores: if . == null then 0 elif test("m$") then (rtrimstr("m") | tonumber) else (tonumber * 1000) end;
  # An init container that keeps running counts as the others do.
  def lasting: .spec.containers + [.spec.initContainers[]? | select(.restartPolicy == "Always")];
  def asked($ours):
    [$pods.items[] | select((.metadata.namespace | startswith("foreman-")) == $ours) | lasting[].resources.requests // {}]
    | {memory: (map(.memory | mib) | add // 0 | round), cpu: (map(.cpu | millicores) | add // 0 | round)};
  asked(true) as $ours | asked(false) as $theirs | $summary
  | "", "### The platform server (D-675)", "",
    "| | Memory, MiB | Processor, thousandths of a core |", "| --- | --- | --- |",
    "| for pods in all | \($allocatable.memory | mib | round) | \($allocatable.cpu | millicores) |",
    "| kept for the system'"'"'s own pods | \($theirs.memory) | \($theirs.cpu) |",
    "| kept for Foreman and Windmill | \($ours.memory) | \($ours.cpu) |",
    "| in use on the whole server now | \(.node.memory.workingSetBytes / 1048576 | round) | \((.node.cpu.usageNanoCores // 0) / 1000000 | round) |",
    "", "| Service | Uses now, MiB |", "| --- | --- |",
    ([.pods[] | select(.podRef.namespace | startswith("foreman-")) | .containers[]
      | {name, mib: ((.memory.workingSetBytes // 0) / 1048576 | round)}] | sort_by(-.mib)[]
      | "| \(.name) | \(.mib) |")' <<<"$allocatable $pods $summary"
