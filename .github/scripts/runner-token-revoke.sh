#!/usr/bin/env bash
# Revoke the runner's cluster token (D-682): delete the Secret `runner-token.sh` made it from. The
# cluster then refuses that token everywhere. The Platform workflow's `runner-token-revoke` job
# runs it right after fetching its short-lived cluster credential.
#
# It makes no new token and writes nothing to Windmill, so a leaked token can be closed before it
# is decided where the next one goes. Until the `runner-token` job has run again, Foreman starts no
# agent run. That job makes a new token once this Secret is gone; while the Secret is there, it
# writes the same one again.
#
# Run again, it finds nothing to delete and passes. It never reads the token.
set -euo pipefail

# The same names as runner-token.sh.
namespace="foreman-runner"
token_secret="foreman-runner-token"

kubectl delete secret "$token_secret" --namespace "$namespace" --ignore-not-found --wait=true >/dev/null
# Look again, so the log never says "revoked" on the delete's word alone.
if [ -n "$(kubectl get secret "$token_secret" --namespace "$namespace" --ignore-not-found --output name)" ]; then
  echo "::error::The Secret $namespace/$token_secret is still there, so the old token may still work. Run the job again." >&2
  exit 1
fi
echo "The runner's cluster token is revoked: the Secret $namespace/$token_secret is gone."
