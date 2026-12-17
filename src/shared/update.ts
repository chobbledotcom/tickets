/** Build markers for backups and the release asset for new sites. */

import * as v from "valibot";
import {
  executeBatchWithoutCacheInvalidation,
  queryAll,
  queryOnePrimary,
} from "#db/client.ts";
import { settingUpsert } from "#db/settings/raw-writes.ts";
import { sql, sqlList } from "#db/sql.ts";
import { compact, lazyRef } from "#fp";
import { BUILD_COMMIT, BUILD_TIMESTAMP } from "#shared/build-info.ts";
import {
  DRY_RUN_RELEASE_ASSET_URL,
  siteBuildDryRunEnabled,
} from "#shared/builder-dry-run.ts";
import { logDebug } from "#shared/logger.ts";
import { countExternalSubrequest } from "#shared/subrequest-budget.ts";
import { parseJson } from "#shared/validation/parse.ts";

const CURRENT_SCRIPT_VERSION_KEY = "current_script_version";

/**
 * Plaintext settings key where the running build records its embedded
 * BUILD_COMMIT. Stored beside the version marker so backups carry the commit
 * running at backup time. A restore uses this to know which commit to redeploy.
 * Empty in development and test builds.
 */
const CURRENT_SCRIPT_COMMIT_KEY = "current_script_commit";

const GITHUB_LATEST_RELEASE_URL =
  "https://api.github.com/repos/chobbledotcom/tickets/releases/latest";

const [getBuildTimestampOverride, setBuildTimestampOverride] = lazyRef<
  string | null
>(() => null);

/** Set a build timestamp override for testing. Pass null to clear. */
export const setBuildTimestampForTest = (ts: string | null): void => {
  setBuildTimestampOverride(ts);
};

/** Reads a constant the build baked in, unless a test stood one in front. */
const effectiveValue =
  (readOverride: () => string | null, baked: string): (() => string) =>
  () => {
    const override = readOverride();
    return override === null ? baked : override;
  };

/** Get the effective build timestamp (override or real). The read-only page
 * names the build with it, so tests can drive a stamped build. */
export const getEffectiveBuildTimestamp = effectiveValue(
  getBuildTimestampOverride,
  BUILD_TIMESTAMP,
);

const [getBuildCommitOverride, setBuildCommitOverride] = lazyRef<string | null>(
  () => null,
);

/** Set a build commit override for testing. Pass null to clear. */
export const setBuildCommitForTest = (commit: string | null): void => {
  setBuildCommitOverride(commit);
};

/** Get the effective build commit (override or real). */
const getEffectiveBuildCommit = effectiveValue(
  getBuildCommitOverride,
  BUILD_COMMIT,
);

const readSettingMarkers = async (
  keys: string[],
): Promise<Map<string, string>> => {
  const rows = await queryAll<{ key: string; value: string }>(
    sql`SELECT key, value FROM settings WHERE key IN (${sqlList(keys)})`,
  );
  return new Map(rows.map((row) => [row.key, row.value]));
};

/**
 * Record the running build's version and commit into settings so a parent
 * host (or a backup) can read them back. Runs on every isolate boot: one
 * combined marker read, writes only on change. A built bundle without an
 * embedded commit must clear a stale one. A dev boot (no build timestamp
 * either) does nothing. Best-effort — failures are logged, never block boot.
 */
export const recordScriptVersion = async (): Promise<void> => {
  try {
    const version = getEffectiveBuildTimestamp();
    const commit = getEffectiveBuildCommit();
    if (!version && !commit) return;
    const stored = await readSettingMarkers([
      CURRENT_SCRIPT_VERSION_KEY,
      CURRENT_SCRIPT_COMMIT_KEY,
    ]);
    // The early return above means a missing commit implies a real build
    // (version is set), which must clear any stale recorded commit.
    const wantedCommit = commit || "";
    const changes = compact<[string, string]>([
      version && stored.get(CURRENT_SCRIPT_VERSION_KEY) !== version
        ? [CURRENT_SCRIPT_VERSION_KEY, version]
        : null,
      (stored.get(CURRENT_SCRIPT_COMMIT_KEY) ?? "") !== wantedCommit
        ? [CURRENT_SCRIPT_COMMIT_KEY, wantedCommit]
        : null,
    ]);
    if (changes.length > 0) {
      // Runs concurrently with the request. The normal write path wipes the
      // settings snapshot the request just loaded.
      await executeBatchWithoutCacheInvalidation(changes.map(settingUpsert));
    }
  } catch (e) {
    logDebug(
      "Migration",
      `Failed to record script version: ${(e as Error).message}`,
    );
  }
};

/**
 * Read the git commit a database recorded for its running script, or "" when
 * unset (older backups, or development builds). A restore reads this from the
 * just-restored data to tell the operator which commit to redeploy.
 */
export const readRecordedScriptCommit = async (): Promise<string> =>
  (
    await queryOnePrimary<{ value: string }>(
      sql`SELECT value FROM settings WHERE key = ${CURRENT_SCRIPT_COMMIT_KEY}`,
    )
  )?.value ?? "";

const GithubReleaseAssetSchema = v.object({
  browser_download_url: v.string(),
  name: v.string(),
});

const GithubReleaseSchema = v.object({
  assets: v.optional(v.array(GithubReleaseAssetSchema), []),
});

/** A release can lack the script that the site builder needs. */
export const fetchLatestRelease = async (): Promise<string | null> => {
  countExternalSubrequest("GitHub release lookup");
  if (siteBuildDryRunEnabled()) return DRY_RUN_RELEASE_ASSET_URL;
  const response = await fetch(GITHUB_LATEST_RELEASE_URL, {
    headers: { Accept: "application/vnd.github.v3+json" },
  });
  if (!response.ok) {
    throw new Error(`GitHub API returned ${response.status}`);
  }
  const data = parseJson(GithubReleaseSchema, await response.text());
  const asset = data.assets.find((a) => a.name === "bunny-script.ts");
  return asset?.browser_download_url ?? null;
};
