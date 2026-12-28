#!/usr/bin/env bash
# Give Foreman's own Windmill its login and its workspace, before it gets a web address (ADR 0136,
# D-645). A new Windmill has one account, admin@windmill.dev, whose password everyone knows. This
# changes that password to the one Didi chose, WINDMILL_ADMIN_PASSWORD, then sets Windmill's public
# address, turns its usage statistics off and makes the workspace. Run again, it changes nothing
# that is right already. To replace a password, sign in and change it in Windmill, then here.
#
# It reaches Windmill through `kubectl port-forward`, so it needs no address. The password and the
# session go to curl through stdin, never as an argument, and nothing Windmill answers is printed.
#
# Settings, from the environment: WINDMILL_ADMIN_PASSWORD, WINDMILL_HOST (its public host name),
# WINDMILL_WORKSPACE. Windmill names the account `admin` in the workspace by itself.
set -euo pipefail
: "${WINDMILL_ADMIN_PASSWORD:?is not set in the platform environment}"
: "${WINDMILL_HOST:?}" "${WINDMILL_WORKSPACE:?}"
email="admin@windmill.dev"
port=18000
api="http://127.0.0.1:$port/api"

fail() {
  echo "::error::$1" >&2
  exit 1
}
if ! [[ "$WINDMILL_ADMIN_PASSWORD" =~ ^[^[:space:][:cntrl:]]{20,128}$ ]]; then
  fail "WINDMILL_ADMIN_PASSWORD must be 20 to 128 characters, with no spaces."
fi

work="$(mktemp -d)"
kubectl port-forward deployment/windmill -n foreman-windmill "$port:8000" >/dev/null 2>"$work/forward" &
forward=$!
trap 'kill "$forward" 2>/dev/null || true; rm -rf "$work"' EXIT

token=""
# call <method> <path> [<JSON body>]: the answer goes to $work/answer, its status to stdout. The
# body and the session reach curl through a config on stdin, with JSON's own quoting.
call() {
  local config
  config="$(BODY="${3:-}" SESSION="$token" jq -rn --arg url "$api$2" --arg method "$1" '
    "url = \($url | tojson)", "request = \($method | tojson)",
    (if env.BODY == "" then empty else "header = \"Content-Type: application/json\"", "data-raw = \(env.BODY | tojson)" end),
    (if env.SESSION == "" then empty else "header = \("Authorization: Bearer \(env.SESSION)" | tojson)" end)')"
  curl --config - --silent --max-time 60 --output "$work/answer" --write-out '%{http_code}' <<<"$config" || true
}
must() {
  local what="$1" status
  shift
  status="$(call "$@")"
  [[ "$status" == 2* ]] || fail "Windmill refused to $what (HTTP status $status)."
}
# sign_in <password>: true and a session in $token, or false.
sign_in() {
  local status
  token=""
  status="$(call POST /auth/login "$(PASSWORD="$1" jq -cn --arg email "$email" '{email: $email, password: env.PASSWORD}')")"
  [[ "$status" == 2* ]] || return 1
  token="$(<"$work/answer")"
  echo "::add-mask::$token"
}

for _ in $(seq 30); do
  [ "$(call GET /version)" = "200" ] && break
  sleep 1
done
[ "$(call GET /version)" = "200" ] || fail "Windmill does not answer through the cluster."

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
