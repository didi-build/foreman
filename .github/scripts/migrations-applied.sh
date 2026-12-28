#!/usr/bin/env bash
# Waits until the newest Database migrations run on main has succeeded (D-606, ADR 0130). A merge
# starts the migrations and the deploys at the same moment, and nobody orders them by hand any
# more, so a deploy asks here first: code never goes live before the migration it needs.
#
# Stops the deploy (exit 1) when that run failed, was cancelled or was skipped, or is not finished
# in time. Reads GitHub only, through `gh` with the job's own token (GH_TOKEN, `actions: read`).
# It runs before the job fetches or uses any credential.
#
# WAIT_ATTEMPTS and WAIT_SECONDS are for the tests: 60 tries, 10 seconds apart, by default.
set -euo pipefail
: "${GH_TOKEN:?}" "${GITHUB_REPOSITORY:?}"
attempts="${WAIT_ATTEMPTS:-60}"
seconds="${WAIT_SECONDS:-10}"

for ((attempt = 1; attempt <= attempts; attempt++)); do
  # A call that fails is tried again like a run that is not finished.
  run="$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/db-migrate.yml/runs?branch=main&per_page=1" \
    --jq '.workflow_runs[0] | "\(.status) \(.conclusion) \(.html_url)"' || true)"
  read -r status conclusion url <<<"$run" || true
  if [ "${status:-}" = "completed" ]; then
    if [ "${conclusion:-}" = "success" ]; then
      echo "The newest Database migrations run succeeded: $url"
      exit 0
    fi
    echo "::error::The newest Database migrations run ended as '$conclusion', so nothing is deployed: $url. Fix it or run it again, then run this workflow again."
    exit 1
  fi
  echo "The newest Database migrations run is '${status:-unknown}'. Waiting (try $attempt of $attempts)."
  if [ "$attempt" -lt "$attempts" ]; then sleep "$seconds"; fi
done
echo "::error::The newest Database migrations run did not finish in time, so nothing is deployed. Once it has succeeded, run this workflow again."
exit 1
