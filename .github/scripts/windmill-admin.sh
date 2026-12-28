#!/usr/bin/env bash
# Shared by the scripts that act as the admin of Foreman's own Windmill (ADR 0136, D-645, D-648).
# Source it: it checks WINDMILL_ADMIN_PASSWORD, opens `kubectl port-forward` to Windmill until the
# script ends, waits until Windmill answers, and gives `fail`, `call`, `must` and `sign_in`.
#
# The password, the session and every body go to curl through stdin, never as an argument, and
# nothing Windmill answers is printed.
set -euo pipefail
: "${WINDMILL_ADMIN_PASSWORD:?is not set in the platform environment}"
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
