#!/usr/bin/env bash
# Stops an apply that Didi's merge does not approve (D-604, D-607, ADR 0130), before the job reads
# any secret. The environments have no reviewer, so this is what keeps the rule:
#
# - STARTED_BY, the run's `github.actor`, must be Didi: a merge or a run by anyone else, such as
#   the runner, applies nothing.
# - DELETES says whether the plan deletes or replaces anything. Anything but `false` counts as yes.
#   Such a plan applies only in a run Didi started by hand with `allow_deletes` (ALLOW_DELETES).
#
# It fails instead of skipping, so the change that is not live yet shows as a red run, and the
# daily check never reads it as applied (src/adapters/github/cluster-releases.ts).
set -euo pipefail
: "${STARTED_BY:?}" "${DELETES:?}"

if [ "$STARTED_BY" != "DiademShoukralla" ]; then
  echo "::error::This run was not started by Didi, so nothing is applied. To apply it, Didi starts this workflow by hand on main."
  exit 1
fi
if [ "$DELETES" != "false" ] && [ "${ALLOW_DELETES:-}" != "true" ]; then
  echo "::error::This plan deletes or replaces something, so nothing is applied. Read the plan in this run's summary. To apply it, start this workflow by hand on main with \"Also apply a plan that deletes or replaces something\" ticked."
  exit 1
fi
echo "Didi's merge, or Didi, started this run: the apply goes on."
