#!/usr/bin/env bash
# Install the pinned Deno desktop binary from nix/desktop-deno.json and check
# its SHA-256 hash. Works on Linux, macOS, and Windows (Git Bash).
set -euo pipefail

pin_file="${DESKTOP_DENO_PIN_FILE:-nix/desktop-deno.json}"

os="$(uname -s)"
arch="$(uname -m)"
case "$os-$arch" in
  Linux-x86_64) target="x86_64-unknown-linux-gnu"; binary="deno" ;;
  Linux-aarch64 | Linux-arm64) target="aarch64-unknown-linux-gnu"; binary="deno" ;;
  Darwin-arm64) target="aarch64-apple-darwin"; binary="deno" ;;
  Darwin-x86_64) target="x86_64-apple-darwin"; binary="deno" ;;
  MINGW*-x86_64 | MSYS*-x86_64 | CYGWIN*-x86_64) target="x86_64-pc-windows-msvc"; binary="deno.exe" ;;
  *)
    echo "Unsupported desktop runner platform: $os-$arch" >&2
    exit 1
    ;;
esac

version="$(jq -er '.version' "$pin_file" | tr -d '\r')"
expected="$(jq -er --arg target "$target" '.targets[$target]' "$pin_file" | tr -d '\r' | tr '[:upper:]' '[:lower:]')"

tools="${RUNNER_TEMP:?RUNNER_TEMP must name a writable directory}/deno-desktop"
mkdir -p "$tools/bin"
archive="$tools/deno-${target}.zip"

curl --fail --silent --show-error --location --retry 3 \
  --output "$archive" \
  "https://github.com/denoland/deno/releases/download/v${version}/deno-${target}.zip"

# Read from stdin so GNU sha256sum does not prepend "\" for backslash paths.
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum -b <"$archive" | awk '{print tolower($1)}')"
else
  actual="$(shasum -a 256 -b <"$archive" | awk '{print tolower($1)}')"
fi

if [ "$actual" != "$expected" ]; then
  echo "Checksum mismatch for deno-${target}.zip: expected $expected, got $actual" >&2
  exit 1
fi

tools_bin="$tools/bin"
deno_bin="$tools_bin/$binary"
cache_dir="$HOME/.cache/deno-desktop"
if [ "$target" = "x86_64-pc-windows-msvc" ]; then
  archive_win="$(cygpath -w "$archive")"
  tools_bin="$(cygpath -w "$tools_bin")"
  deno_bin="$(cygpath -w "$deno_bin")"
  cache_dir="$(cygpath -w "$cache_dir")"
  ARCHIVE_PATH="$archive_win" DEST_DIR="$tools_bin" \
    powershell.exe -NoProfile -NonInteractive -Command \
      'Expand-Archive -LiteralPath $env:ARCHIVE_PATH -DestinationPath $env:DEST_DIR -Force'
else
  unzip -q -o "$archive" -d "$tools/bin"
fi
chmod +x "$tools/bin/$binary"

installed="$("$tools/bin/$binary" --version | head -n 1 | tr -d '\r' | cut -d ' ' -f 2)"
if [ "$installed" != "$version" ]; then
  echo "The installed desktop Deno is $installed, expected $version." >&2
  exit 1
fi

echo "$tools_bin" >>"${GITHUB_PATH:?GITHUB_PATH must name the path file}"
echo "DENO_DIR=$cache_dir" >>"${GITHUB_ENV:?GITHUB_ENV must name the env file}"
echo "DENO_DESKTOP_BIN=$deno_bin" >>"${GITHUB_ENV:?GITHUB_ENV must name the env file}"
echo "DENO_DESKTOP_DIR=$cache_dir" >>"${GITHUB_ENV:?GITHUB_ENV must name the env file}"
echo "deno-version=$version" >>"${GITHUB_OUTPUT:?GITHUB_OUTPUT must name the output file}"
echo "target=$target" >>"${GITHUB_OUTPUT:?GITHUB_OUTPUT must name the output file}"
