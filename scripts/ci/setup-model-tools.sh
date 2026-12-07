#!/usr/bin/env bash
# Install the tools that one model check needs, without devenv: Deno (via
# setup-deno.sh), Java, and the Apalache checker. The model jobs use this
# instead of the devenv setup, which takes longer than most checks.
#
# The Apalache version and hash must match the `apalacheArchive` in devenv.nix.
# The test at test/scripts/ci/setup-model-tools.test.ts enforces both.
set -euo pipefail

APALACHE_VERSION="0.62.1"
APALACHE_SHA256="93fef2f381d30465eff906a2d6afa3358cb2c9adf6a8aad3bec0ded4f45432bb"

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bash "$script_dir/setup-deno.sh"

# jscpd:ignore-start -- curl download and sha256 verify for Apalache archive
tools="${RUNNER_TEMP:?RUNNER_TEMP must name a writable directory}/model-tools"
mkdir -p "$tools/bin"

curl --fail --silent --show-error --location --retry 3 \
  --output "$tools/apalache.tgz" \
  "https://github.com/apalache-mc/apalache/releases/download/v${APALACHE_VERSION}/apalache-${APALACHE_VERSION}.tgz"
echo "$APALACHE_SHA256  $tools/apalache.tgz" | sha256sum --check --quiet
# jscpd:ignore-end
tar -xOzf "$tools/apalache.tgz" "apalache-${APALACHE_VERSION}/lib/apalache.jar" \
  >"$tools/apalache.jar"

# Apalache needs Java 21. The runner default can be older, so use the image
# copy of Java 21 and install a headless runtime only when the image has none.
java_bin=""
if [ -n "${JAVA_HOME_21_X64:-}" ] && [ -x "$JAVA_HOME_21_X64/bin/java" ]; then
  java_bin="$JAVA_HOME_21_X64/bin/java"
elif [ -x /usr/lib/jvm/java-21-openjdk-amd64/bin/java ]; then
  java_bin=/usr/lib/jvm/java-21-openjdk-amd64/bin/java
else
  sudo -n apt-get update --quiet
  sudo -n apt-get install --yes --no-install-recommends openjdk-21-jre-headless
  java_bin=/usr/lib/jvm/java-21-openjdk-amd64/bin/java
fi

# The checker command is the one that devenv.nix names.
printf '#!/usr/bin/env bash\nexec "%s" -jar "%s" "$@"\n' "$java_bin" "$tools/apalache.jar" \
  >"$tools/bin/apalache-mc"
chmod +x "$tools/bin/apalache-mc"

"$tools/bin/apalache-mc" version
echo "$tools/bin" >>"${GITHUB_PATH:?GITHUB_PATH must name the path file}"
