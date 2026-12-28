#!/usr/bin/env bash
# Back up one Postgres database into one encrypted file, and prove first that it restores (D-629,
# docs/runbooks/database-backup.md). Foreman's nightly job (.github/workflows/db-backup.yml) runs
# it in the official postgres image. It is not tied to GitHub or to Foreman's schema: our own
# Windmill's database uses it too, with its own settings (.github/workflows/windmill-upkeep.yml).
#
# 1. pg_dump writes the database, in the custom format, to a private temporary folder. A database
#    that only its own machine can reach is dumped there, and its dump is read from BACKUP_DUMP_FILE.
# 2. db-restore.sh, the script a real restore uses, restores that file into a new, empty
#    PostgreSQL started here, reachable only through a socket in that folder. Every table in the
#    dump must be there. Any error stops the run, so a file that does not restore is never kept.
# 3. age encrypts the file to the public keys in BACKUP_RECIPIENTS_FILE. This job never holds the
#    private key, so nothing that reaches the job can open an older backup.
#
# Settings, all from the environment:
#   BACKUP_DATABASE_URL         the connection string (postgresql://...). Never printed.
#   BACKUP_DUMP_FILE            instead of the connection string: a dump in the custom format, such
#                               as /dev/stdin.
#   BACKUP_RECIPIENTS_FILE      age public keys, one per line; `#` starts a comment.
#   BACKUP_OUTPUT               the encrypted file to write.
#   BACKUP_CA_FILE              optional: the CA certificate the server's must chain to. With it,
#                               the connection uses TLS checked against it and the host name.
#   BACKUP_SCHEMAS              optional: the schemas to dump, separated by spaces. All if empty.
#   BACKUP_BEFORE_RESTORE_FILE  optional: SQL a restore runs first, such as the roles that the
#                               dump's grants name. pg_dump leaves roles out.
#
# It needs bash, coreutils, age and PostgreSQL's client and server programs on the PATH, of the
# database's major version or newer, and a user other than root (initdb refuses root).
set -euo pipefail
umask 077
dump_file="${BACKUP_DUMP_FILE:-}"
[ -n "$dump_file" ] || : "${BACKUP_DATABASE_URL:?}"
: "${BACKUP_RECIPIENTS_FILE:?}" "${BACKUP_OUTPUT:?}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
schemas="${BACKUP_SCHEMAS:-}"
before="${BACKUP_BEFORE_RESTORE_FILE:-}"

work="$(mktemp -d)"
scratch="$work/scratch"
cleanup() {
  if [ -f "$scratch/postmaster.pid" ]; then
    pg_ctl --pgdata="$scratch" --mode=immediate stop >/dev/null 2>&1 || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

# The log may be public. libpq's errors can quote the host and the user, so those parts of the
# connection string are replaced, as are IP addresses.
url="${BACKUP_DATABASE_URL:-}"
login="${url#*://}"
address="${login##*@}"
login="${login%@*}"
host="${address%%[:/?]*}"
show_errors() {
  local errors
  errors="$(<"$work/errors")"
  [ -z "$url" ] || errors="${errors//"$url"/<database url>}"
  [ -z "$login" ] || errors="${errors//"$login"/<login>}"
  [ -z "${login#*:}" ] || errors="${errors//"${login#*:}"/<password>}"
  [ -z "${login%%:*}" ] || errors="${errors//"${login%%:*}"/<user>}"
  [ -z "$host" ] || errors="${errors//"$host"/<host>}"
  sed -E 's/\(([0-9]{1,3}\.){3}[0-9]{1,3}\)|\([0-9a-fA-F:]*:[0-9a-fA-F:]*\)/(<ip>)/g' <<<"$errors" >&2
}
fail() {
  if [ -s "$work/errors" ]; then show_errors; fi
  echo "The backup stopped: $1 Nothing was kept." >&2
  exit 1
}

# Checked before the long steps: age refuses a file with no public key in it.
age --encrypt --recipients-file "$BACKUP_RECIPIENTS_FILE" --output /dev/null </dev/null 2>"$work/errors" ||
  fail "there is no usable public key to encrypt to."

if [ -n "$dump_file" ]; then
  echo "Reading the dump."
  cat "$dump_file" >"$work/dump"
else
  echo "Dumping the database."
  arguments=(--format=custom --no-password --strict-names --file="$work/dump")
  for schema in $schemas; do arguments+=(--schema="$schema"); done
  if [ -n "${BACKUP_CA_FILE:-}" ]; then
    export PGSSLMODE=verify-full PGSSLROOTCERT="$BACKUP_CA_FILE" PGGSSENCMODE=disable
  fi
  PGCONNECT_TIMEOUT=30 PGAPPNAME=foreman-db-backup \
    pg_dump "${arguments[@]}" --dbname="$url" 2>"$work/errors" ||
    fail "pg_dump failed."
  unset PGSSLMODE PGSSLROOTCERT PGGSSENCMODE
fi

echo "Restoring the dump into an empty PostgreSQL to prove that it works."
{
  initdb --pgdata="$scratch" --username=postgres --auth=trust --encoding=UTF8 --locale=C --no-sync
  pg_ctl --pgdata="$scratch" --log="$work/server.log" --wait start \
    --options="-c listen_addresses='' -c unix_socket_directories='$work' -c fsync=off"
} >/dev/null 2>"$work/errors" || fail "the empty PostgreSQL did not start."
scratch_url="postgresql://postgres@/postgres?host=$work"
RESTORE_DATABASE_URL="$scratch_url" RESTORE_BEFORE_FILE="$before" \
  "$here/db-restore.sh" "$work/dump" >/dev/null 2>"$work/errors" ||
  fail "the dump does not restore."

expected="$(pg_restore --list "$work/dump" | grep -cE '^[0-9]+; [0-9]+ [0-9]+ TABLE DATA ' || true)"
restored="$(psql -X -At --dbname="$scratch_url" 2>"$work/errors" --command="
  select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind = 'r' and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'")" ||
  fail "the restored tables could not be counted."
if [ "$expected" -eq 0 ] || [ "$restored" -ne "$expected" ]; then
  fail "the dump holds the data of $expected tables, and $restored were restored."
fi

age --encrypt --recipients-file "$BACKUP_RECIPIENTS_FILE" --output "$work/encrypted" "$work/dump" 2>"$work/errors" ||
  fail "the dump could not be encrypted."
# Only the encrypted file leaves this script, so whoever uploads it may read it.
install -m 0644 "$work/encrypted" "$BACKUP_OUTPUT"
echo "The dump restores: $restored tables. The encrypted file is $(stat -c %s "$BACKUP_OUTPUT") bytes."
