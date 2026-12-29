#!/usr/bin/env bash
# Install the pinned Biome binary without devenv, verified by SHA-256.
#
# BIOME_VERSION must match the schema URL in biome.json. The test at
# test/scripts/ci/setup-model-tools.test.ts enforces that pin.
set -euo pipefail

BIOME_VERSION="2.4.16"
BIOME_SHA256="ec7600bbe80d257aacd6ebc9d7e8e7b29c0c58771c67dcfe9e35831c04d2c12c"

bash "$(dirname "$0")/verified-download.sh" Biome biome-tools \
  "https://registry.npmjs.org/@biomejs/cli-linux-x64/-/cli-linux-x64-${BIOME_VERSION}.tgz" \
  "$BIOME_SHA256" biome.tgz

tools="${RUNNER_TEMP}/biome-tools"
tar -xzf "$tools/biome.tgz" -C "$tools" package/biome
install -m 755 "$tools/package/biome" "$tools/bin/biome"

if ! "$tools/bin/biome" --version | grep -Fq "$BIOME_VERSION"; then
  echo "The installed Biome is not version $BIOME_VERSION." >&2
  exit 1
fi

echo "$tools/bin" >>"${GITHUB_PATH:?GITHUB_PATH must name the path file}"
