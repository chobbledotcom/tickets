#!/usr/bin/env bash
# Shared helper for CI tool installers: require Linux x86_64, create the tool
# directory under RUNNER_TEMP, download the archive, and verify its SHA-256.
#
# Usage: verified-download.sh <name> <subdir> <url> <sha256> <archive-name>
set -euo pipefail

name="$1"
subdir="$2"
url="$3"
sha256="$4"
archive="$5"

if [ "$(uname -s)-$(uname -m)" != "Linux-x86_64" ]; then
  echo "$name CI setup supports only Linux x86_64." >&2
  exit 1
fi

tools="${RUNNER_TEMP:?RUNNER_TEMP must name a writable directory}/$subdir"
mkdir -p "$tools/bin"

curl --fail --silent --show-error --location --retry 3 \
  --output "$tools/$archive" \
  "$url"
echo "$sha256  $tools/$archive" | sha256sum --check --quiet
