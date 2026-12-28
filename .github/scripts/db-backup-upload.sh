#!/usr/bin/env bash
# Upload one encrypted backup to S3-compatible storage, such as Cloudflare R2 (D-621). It runs
# apart from db-backup.sh, so nothing holds both the database's and the storage's credential.
#
# Settings, all from the environment:
#   BACKUP_FILE            the encrypted file.
#   BACKUP_NAME            the database's folder in the bucket, such as `foreman`.
#   BACKUP_S3_ENDPOINT     https://<account id>.r2.cloudflarestorage.com for R2.
#   BACKUP_S3_BUCKET       the bucket.
#   BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY  a key for that bucket only.
#   BACKUP_S3_REGION       optional: `auto`, R2's, by default.
#
# The object's name holds the time to the second, so no backup replaces another. The storage
# deletes old ones by its own rule, never this script. It needs bash, coreutils and curl 7.84 or
# newer. One request sends the file, which S3 and R2 allow up to about 5 GB.
set -euo pipefail
: "${BACKUP_FILE:?}" "${BACKUP_NAME:?}" "${BACKUP_S3_ENDPOINT:?}" "${BACKUP_S3_BUCKET:?}"
: "${BACKUP_S3_ACCESS_KEY_ID:?}" "${BACKUP_S3_SECRET_ACCESS_KEY:?}"
if ! [[ "$BACKUP_NAME" =~ ^[a-z0-9-]+$ ]]; then
  echo "BACKUP_NAME may hold only lowercase letters, digits and hyphens." >&2
  exit 1
fi
if [ "$(head -c 21 "$BACKUP_FILE")" != "age-encryption.org/v1" ]; then
  echo "The file is not encrypted with age, so it was not uploaded." >&2
  exit 1
fi

key="$BACKUP_NAME/$(date -u +%Y-%m-%dT%H-%M-%SZ).dump.age"
read -r sha256 _ < <(sha256sum <"$BACKUP_FILE")
read -r md5 _ < <(md5sum <"$BACKUP_FILE")

# The key pair reaches curl through stdin, never as an argument. The storage checks the file
# against its SHA-256. It answers with the MD5 of what it kept, which must be the file's.
etag="$(
  curl --config - --silent --show-error --fail --retry 3 --max-time 1800 \
    --aws-sigv4 "aws:amz:${BACKUP_S3_REGION:-auto}:s3" --header "x-amz-content-sha256: $sha256" \
    --upload-file "$BACKUP_FILE" --output /dev/null --write-out '%header{etag}' \
    "$BACKUP_S3_ENDPOINT/$BACKUP_S3_BUCKET/$key" \
    <<<"user = \"$BACKUP_S3_ACCESS_KEY_ID:$BACKUP_S3_SECRET_ACCESS_KEY\""
)"
if [ "${etag//\"/}" != "$md5" ]; then
  echo "The storage did not confirm the file it kept, so do not count on this backup." >&2
  exit 1
fi
echo "Uploaded $key."
