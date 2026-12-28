#!/usr/bin/env bash
# Install age, which encrypts the database backups, at an exact version (D-629). The sha256 was
# read on 2026-12-28 from the file downloaded from the release. A new version changes the version
# and the hash together, in a pull request Didi reviews (`.github/` is a privileged path).
#
# Usage: install-age.sh <folder>. It puts the programs `age` and `age-keygen` there.
set -euo pipefail
folder="${1:?Usage: install-age.sh <folder>}"

AGE_VERSION="v1.3.2"
AGE_SHA256="cbe24006683f8eb669266162894b9a522a1af52f2665fbc63a4bb032ed26ac10"

mkdir -p "$folder"
curl --fail --silent --show-error --location --retry 3 --output "$folder/age.tar.gz" \
  "https://github.com/FiloSottile/age/releases/download/${AGE_VERSION}/age-${AGE_VERSION}-linux-amd64.tar.gz"
echo "${AGE_SHA256}  $folder/age.tar.gz" | sha256sum --check --strict --quiet
tar -xzf "$folder/age.tar.gz" -C "$folder" --strip-components=1 age/age age/age-keygen
rm "$folder/age.tar.gz"
chmod 0755 "$folder/age" "$folder/age-keygen"
echo "age ${AGE_VERSION} installed, checksum verified."
