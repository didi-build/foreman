#!/usr/bin/env bash
# Give Foreman's own Windmill its login and its workspace, before it gets a web address (ADR 0136,
# D-645). A new Windmill has one account, admin@windmill.dev, whose password everyone knows. This
# changes that password to the one Didi chose, WINDMILL_ADMIN_PASSWORD, then sets Windmill's public
# address, turns its usage statistics off and makes the workspace. Run again, it changes nothing
# that is right already. To replace a password, sign in and change it in Windmill, then here.
#
# It reaches Windmill through the cluster (windmill-admin.sh), so it needs no address.
#
# Settings, from the environment: WINDMILL_ADMIN_PASSWORD, WINDMILL_HOST (its public host name),
# WINDMILL_WORKSPACE. Windmill names the account `admin` in the workspace by itself.
set -euo pipefail
: "${WINDMILL_ADMIN_PASSWORD:?is not set in the platform environment}"
: "${WINDMILL_HOST:?}" "${WINDMILL_WORKSPACE:?}"
# shellcheck source=.github/scripts/windmill-admin.sh
source "$(dirname "${BASH_SOURCE[0]}")/windmill-admin.sh"

if sign_in "$WINDMILL_ADMIN_PASSWORD"; then
  echo "- The login already has your password."
elif sign_in changeme; then
  must "set the password" POST /users/setpassword "$(jq -cn '{password: env.WINDMILL_ADMIN_PASSWORD}')"
  sign_in "$WINDMILL_ADMIN_PASSWORD" || fail "The new password does not sign in."
  echo "- The login has your password now."
else
  fail "Neither the first password nor WINDMILL_ADMIN_PASSWORD signs in. It was changed in Windmill: update the secret."
fi
session="$token"
if sign_in changeme; then fail "The password everyone knows still signs in."; fi
token="$session"

must "set its address" POST /settings/global/base_url "$(jq -cn --arg v "https://$WINDMILL_HOST" '{value: $v}')"
must "turn its statistics off" POST /settings/global/disable_stats '{"value":true}'
echo "- Its address is https://$WINDMILL_HOST, and it sends no usage statistics."

must "look for the workspace" POST /workspaces/exists "$(jq -cn '{id: env.WINDMILL_WORKSPACE}')"
if [ "$(<"$work/answer")" = "true" ]; then
  echo "- The workspace $WINDMILL_WORKSPACE exists."
else
  must "make the workspace" POST /workspaces/create \
    "$(jq -cn '{id: env.WINDMILL_WORKSPACE, name: env.WINDMILL_WORKSPACE}')"
  echo "- The workspace $WINDMILL_WORKSPACE is made."
fi
must "end this session" POST /auth/logout
