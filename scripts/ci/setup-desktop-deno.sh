#!/usr/bin/env bash
# Install the pinned Deno desktop binary from nix/desktop-deno.json and check
# its SHA-256 hash. Works on Linux, macOS, and Windows (Git Bash).
set -euo pipefail

pin_file="${DESKTOP_DENO_PIN_FILE:-nix/desktop-deno.json}"

os="$(uname -s)"
arch="$(uname -m)"
binary="deno"
case "$os-$arch" in
  Linux-x86_64)
    target="x86_64-unknown-linux-gnu"
    ;;
  Linux-aarch64 | Linux-arm64)
    target="aarch64-unknown-linux-gnu"
    ;;
  Darwin-arm64)
    target="aarch64-apple-darwin"
    ;;
  Darwin-x86_64)
    target="x86_64-apple-darwin"
    ;;
  MINGW*-x86_64 | MSYS*-x86_64 | CYGWIN*-x86_64)
    target="x86_64-pc-windows-msvc"
    binary="deno.exe"
    ;;
  *)
    echo "Unsupported desktop runner platform: $os-$arch" >&2
    exit 1
    ;;
esac

version="$(jq -er '.version' "$pin_file" | tr -d '\r')"
expected="$(
  jq -er --arg t "$target" '.targets[$t] | ascii_downcase' "$pin_file" \
    | tr -d '\r'
)"

tools="${RUNNER_TEMP:?RUNNER_TEMP must name a writable directory}/deno-desktop"
mkdir -p "$tools/bin"
archive="$tools/deno-${target}.zip"

base_url="https://github.com/denoland/deno/releases/download/v${version}"
curl --fail --silent --show-error --location --retry 3 \
  --output "$archive" \
  "${base_url}/deno-${target}.zip"

# Read from stdin so GNU sha256sum does not prepend "\" for backslash paths.
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum -b <"$archive" | awk '{print tolower($1)}')"
else
  actual="$(shasum -a 256 -b <"$archive" | awk '{print tolower($1)}')"
fi

if [ "$actual" != "$expected" ]; then
  echo "Checksum mismatch for deno-${target}.zip:" >&2
  echo "  expected $expected" >&2
  echo "  got      $actual" >&2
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
  ps_cmd='Expand-Archive -Force'
  ps_cmd+=' -LiteralPath $env:ARCHIVE_PATH'
  ps_cmd+=' -DestinationPath $env:DEST_DIR'
  ARCHIVE_PATH="$archive_win" DEST_DIR="$tools_bin" \
    powershell.exe -NoProfile -NonInteractive -Command "$ps_cmd"
else
  unzip -q -o "$archive" -d "$tools/bin"
fi
chmod +x "$tools/bin/$binary"

installed="$(
  "$tools/bin/$binary" --version | head -n 1 | tr -d '\r' | cut -d ' ' -f 2
)"
if [ "$installed" != "$version" ]; then
  echo "The installed desktop Deno is $installed, expected $version." >&2
  exit 1
fi

path_file="${GITHUB_PATH:?GITHUB_PATH must name the path file}"
env_file="${GITHUB_ENV:?GITHUB_ENV must name the env file}"
output_file="${GITHUB_OUTPUT:?GITHUB_OUTPUT must name the output file}"

echo "$tools_bin" >>"$path_file"
echo "DENO_DIR=$cache_dir" >>"$env_file"
echo "DENO_DESKTOP_BIN=$deno_bin" >>"$env_file"
echo "DENO_DESKTOP_DIR=$cache_dir" >>"$env_file"
echo "deno-version=$version" >>"$output_file"
echo "target=$target" >>"$output_file"
