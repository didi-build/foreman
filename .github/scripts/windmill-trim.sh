#!/usr/bin/env bash
# Run windmill-trim.sql in the database of Foreman's own Windmill (D-644). Postgres has no network
# address there, so psql runs in its container and reads the file from stdin.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
trimmed="$(kubectl exec --stdin deployment/windmill -n foreman-windmill --container postgres -- \
  psql -X -At --username windmill --set=ON_ERROR_STOP=1 --file=- <"$here/windmill-trim.sql")"
echo
echo "Old script versions emptied: $trimmed."
