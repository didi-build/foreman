#!/usr/bin/env bash
# Copy the values Foreman's flows read from Windmill Cloud to Foreman's own Windmill (ADR 0136,
# D-648), so nobody copies keys by hand. The paths are the `windmill_path` entries of
# flows/windmill.yaml. The deploy writes every other value itself. Run again, it changes only what
# differs. It deletes nothing, and it writes nothing to Windmill Cloud.
#
# It reads with WINDMILL_CLOUD_READ_TOKEN, whose only scope is `variables:read:f/foreman/*`, and
# writes as the admin through the cluster (windmill-admin.sh). Every value is read back and
# compared. The log names paths only: no value, and no answer from either Windmill, is printed.
#
# Settings, from the environment: WINDMILL_ADMIN_PASSWORD, WINDMILL_CLOUD_READ_TOKEN,
# WINDMILL_CLOUD_HOST, WINDMILL_WORKSPACE (the same name in both).
set -euo pipefail
: "${WINDMILL_ADMIN_PASSWORD:?is not set in the platform environment}"
: "${WINDMILL_CLOUD_READ_TOKEN:?is not set in the platform environment}"
: "${WINDMILL_CLOUD_HOST:?}" "${WINDMILL_WORKSPACE:?}"
flows="${FLOWS_FILE:-flows/windmill.yaml}"
mapfile -t paths < <(sed -nE 's|^ +windmill_path: (f/foreman/[a-z0-9_/-]+)$|\1|p' "$flows")

# shellcheck source=.github/scripts/windmill-admin.sh
source "$(dirname "${BASH_SOURCE[0]}")/windmill-admin.sh"
[ "${#paths[@]}" -gt 0 ] || fail "$flows names no windmill_path."
sign_in "$WINDMILL_ADMIN_PASSWORD" || fail "WINDMILL_ADMIN_PASSWORD does not sign in."

own="/w/$WINDMILL_WORKSPACE"
# What a variable is: its value, whether it is secret and its description, in one fixed form.
fields='{value, is_secret, description: (.description // "")}'
# get <path>: the status of reading one variable, whose answer goes to $work/answer.
get() {
  call GET "$own/variables/get/$1?decrypt_secret=true"
}
get_from_cloud() {
  local api="https://$WINDMILL_CLOUD_HOST/api" token="$WINDMILL_CLOUD_READ_TOKEN"
  get "$1"
}

must "look for the folder" GET "$own/folders/exists/foreman"
if [ "$(<"$work/answer")" != "true" ]; then
  must "make the folder" POST "$own/folders/create" '{"name":"foreman"}'
  echo "- Made the folder foreman."
fi

missing=0
for path in "${paths[@]}"; do
  status="$(get_from_cloud "$path")"
  if [ "$status" = "404" ]; then
    echo "- \`$path\`: **not on Windmill Cloud**"
    missing=$((missing + 1))
    continue
  fi
  [ "$status" = "200" ] || fail "Windmill Cloud refused to read $path (HTTP status $status)."
  wanted="$(jq -c "$fields" "$work/answer")"

  status="$(get "$path")"
  case "$status" in
    200)
      if [ "$(jq -c "$fields" "$work/answer")" = "$wanted" ]; then
        echo "- \`$path\`: the same already"
        continue
      fi
      must "change $path" POST "$own/variables/update/$path" "$wanted"
      done_text="updated"
      ;;
    404)
      must "write $path" POST "$own/variables/create" \
        "$(WANTED="$wanted" jq -cn --arg path "$path" 'env.WANTED | fromjson + {path: $path}')"
      done_text="copied"
      ;;
    *) fail "Foreman's own Windmill refused to read $path (HTTP status $status)." ;;
  esac
  status="$(get "$path")"
  if [ "$status" != "200" ] || [ "$(jq -c "$fields" "$work/answer")" != "$wanted" ]; then
    fail "$path does not read back as it was written."
  fi
  echo "- \`$path\`: $done_text"
done
echo
echo "$((${#paths[@]} - missing)) of ${#paths[@]} values are the same in both."
must "end this session" POST /auth/logout
