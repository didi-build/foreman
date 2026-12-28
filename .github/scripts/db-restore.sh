#!/usr/bin/env bash
# Restore a decrypted backup into an empty database (D-629, docs/runbooks/database-backup.md). The
# nightly backup runs this same script on every dump, so the way back is tried every night.
#
# Usage: db-restore.sh <dump file>. Settings, from the environment:
#   RESTORE_DATABASE_URL  the empty database's connection string, as a user who may create roles.
#   RESTORE_BEFORE_FILE   optional: SQL to run first, such as .github/db-backup/foreman-roles.sql.
#
# The dump goes in as one transaction: the first error undoes all of it. Everything restored
# belongs to the user who connects, whatever owned it before.
set -euo pipefail
: "${RESTORE_DATABASE_URL:?}"
dump="${1:?Usage: db-restore.sh <dump file>}"

if [ -n "${RESTORE_BEFORE_FILE:-}" ]; then
  psql -X -q --no-password --set=ON_ERROR_STOP=1 --dbname="$RESTORE_DATABASE_URL" --file="$RESTORE_BEFORE_FILE"
fi
pg_restore --no-password --no-owner --single-transaction --exit-on-error --dbname="$RESTORE_DATABASE_URL" "$dump"
echo "Restored."
