#!/usr/bin/env bash
# Install the pinned Deno binary without devenv, verified by SHA-256.
#
# DENO_VERSION must match `denoVersion` in devenv.nix. The test at
# test/scripts/ci/setup-model-tools.test.ts enforces that pin.
set -euo pipefail

DENO_VERSION="2.5.6"
DENO_SHA256="fd4f6abc1b6a134fa9a4dba56519f1631f44c88e04e4e3e9a8ff5975dfa66e1a"

if [ "$(uname -s)-$(uname -m)" != "Linux-x86_64" ]; then
  echo "Deno CI setup supports only Linux x86_64." >&2
  exit 1
fi

tools="${RUNNER_TEMP:?RUNNER_TEMP must name a writable directory}/deno-tools"
mkdir -p "$tools/bin"

curl --fail --silent --show-error --location --retry 3 \
  --output "$tools/deno.zip" \
  "https://github.com/denoland/deno/releases/download/v${DENO_VERSION}/deno-x86_64-unknown-linux-gnu.zip"
echo "$DENO_SHA256  $tools/deno.zip" | sha256sum --check --quiet
unzip -q -o "$tools/deno.zip" -d "$tools/bin"

if [ "$("$tools/bin/deno" --version | head -n 1 | cut -d ' ' -f 2)" != "$DENO_VERSION" ]; then
  echo "The installed Deno is not version $DENO_VERSION." >&2
  exit 1
fi

echo "$tools/bin" >>"${GITHUB_PATH:?GITHUB_PATH must name the path file}"
echo "DENO_DIR=$HOME/.cache/deno" >>"${GITHUB_ENV:?GITHUB_ENV must name the env file}"
echo "deno-version=$DENO_VERSION" >>"${GITHUB_OUTPUT:?GITHUB_OUTPUT must name the output file}"
