/**
 * Safe dependency upgrade script.
 *
 * Only upgrades to versions published at least 2 weeks ago,
 * reducing risk from supply chain attacks via newly-hijacked packages.
 *
 * Usage:
 *   deno run --allow-read --allow-write --allow-net scripts/safe-upgrade.ts
 *   deno run --allow-read --allow-write --allow-net scripts/safe-upgrade.ts --dry-run
 *   deno run --allow-read --allow-write --allow-net scripts/safe-upgrade.ts --min-age-days=30
 */

import { parseArgs } from "@std/cli/parse-args";
import { join } from "@std/path";
import * as v from "valibot";
import { errorMessage } from "#shared/error-message.ts";
import { requireValue } from "#shared/required-value.ts";
import { NonNegativeIntSchema } from "#shared/validation/number.ts";
import { stringRecordSchema } from "#shared/validation/stored-json.ts";
import { projectRoot } from "./project-root.ts";
import { readParsedJson } from "./read-json.ts";

const DEFAULT_MIN_AGE_DAYS = 14;
const DENO_JSON_PATH = join(projectRoot, "deno.json");

const CliArgsSchema = v.object({
  "dry-run": v.boolean(),
  "min-age-days": v.pipe(
    v.array(NonNegativeIntSchema),
    v.transform((values) => values.at(-1) ?? DEFAULT_MIN_AGE_DAYS),
  ),
});

const NpmPackageSchema = v.object({
  time: stringRecordSchema,
});

const JsrVersionEntrySchema = v.object({
  createdAt: v.string(),
  version: v.string(),
});

const JsrVersionsSchema = v.union([
  v.array(JsrVersionEntrySchema),
  v.pipe(
    v.object({
      items: v.optional(v.array(JsrVersionEntrySchema), []),
    }),
    v.transform(({ items }) => items),
  ),
]);

const DenoJsonSchema = v.object({
  imports: stringRecordSchema,
});

interface VersionInfo {
  publishedAt: Date;
  version: string;
}

interface UpgradeResult {
  currentSpec: string;
  currentVersion: string | null;
  error: string | null;
  name: string;
  newPublishedAt: Date | null;
  newVersion: string | null;
  registry: "npm" | "jsr";
  skippedNewer: string | null;
}

interface AvailableUpgrade extends UpgradeResult {
  newPublishedAt: Date;
  newVersion: string;
}

function parseCliArgs(): { dryRun: boolean; minAgeDays: number } {
  const raw = parseArgs(Deno.args, {
    boolean: ["dry-run"],
    collect: ["min-age-days"],
    string: ["min-age-days"],
  });
  const result = v.safeParse(CliArgsSchema, raw);
  if (!result.success) {
    console.error("Invalid --min-age-days value");
    Deno.exit(1);
  }
  return {
    dryRun: result.output["dry-run"],
    minAgeDays: result.output["min-age-days"],
  };
}

/** Extract the base version from a specifier like ^0.17.0, ^5, ~1.2, or 1 */
function parseVersionSpec(spec: string): {
  prefix: string;
  version: string;
} | null {
  const match = spec.match(/^([~^]?)(\d+)(?:\.(\d+))?(?:\.(\d+))?$/);
  if (!match) return null;
  const prefix = requireValue(match[1], "Version prefix capture is missing");
  const major = requireValue(match[2], "Version major capture is missing");
  const minor = match[3] ?? "0";
  const patch = match[4] ?? "0";
  return { prefix, version: `${major}.${minor}.${patch}` };
}

const versionParts = (version: string): [number, number, number] => {
  const parts = version.split(".");
  if (parts.length !== 3) throw new Error(`Invalid version: ${version}`);
  return [
    Number(requireValue(parts[0], `Invalid version: ${version}`)),
    Number(requireValue(parts[1], `Invalid version: ${version}`)),
    Number(requireValue(parts[2], `Invalid version: ${version}`)),
  ];
};

function compareVersions(a: string, b: string): number {
  const [majorA, minorA, patchA] = versionParts(a);
  const [majorB, minorB, patchB] = versionParts(b);
  if (majorA !== majorB) return majorA - majorB;
  if (minorA !== minorB) return minorA - minorB;
  return patchA - patchB;
}

const isStableSemver = (version: string): boolean =>
  !/[-+]/.test(version) && /^\d+\.\d+\.\d+$/.test(version);

async function fetchNpmVersions(pkg: string): Promise<VersionInfo[]> {
  const resp = await fetch(`https://registry.npmjs.org/${pkg}`);
  if (!resp.ok) {
    throw new Error(`npm registry returned ${resp.status} for ${pkg}`);
  }
  const { time } = v.parse(NpmPackageSchema, await resp.json());
  return Object.entries(time)
    .filter(
      ([ver]) => ver !== "created" && ver !== "modified" && isStableSemver(ver),
    )
    .map(([ver, dateStr]) => ({
      publishedAt: new Date(dateStr),
      version: ver,
    }));
}

async function fetchJsrVersions(
  scope: string,
  name: string,
): Promise<VersionInfo[]> {
  const resp = await fetch(
    `https://jsr.io/api/scopes/${scope}/packages/${name}/versions`,
  );
  if (!resp.ok) {
    throw new Error(`JSR API returned ${resp.status} for @${scope}/${name}`);
  }
  const data = v.parse(JsrVersionsSchema, await resp.json());
  return data
    .filter((entry) => isStableSemver(entry.version))
    .map((entry) => ({
      publishedAt: new Date(entry.createdAt),
      version: entry.version,
    }));
}

/**
 * Split an "npm:"/"jsr:" specifier into its package name and version range.
 * Returns an error string when the specifier is malformed or unrecognized.
 */
function parsePackageSpecifier(
  specifier: string,
): { pkgName: string; versionRange: string } | { error: string } {
  if (!specifier.startsWith("npm:") && !specifier.startsWith("jsr:")) {
    return { error: "unknown registry" };
  }
  const withoutPrefix = specifier.slice(4);
  const atIdx = withoutPrefix.lastIndexOf("@");
  if (atIdx <= 0) {
    return { error: "no version specifier found" };
  }
  return {
    pkgName: withoutPrefix.slice(0, atIdx),
    versionRange: withoutPrefix.slice(atIdx + 1),
  };
}

/** Fetch all stable versions for a package from its registry. */
function fetchVersionsFor(
  registry: "npm" | "jsr",
  pkgName: string,
): Promise<VersionInfo[]> {
  if (registry === "npm") {
    return fetchNpmVersions(pkgName);
  }
  const withoutAt = pkgName.startsWith("@") ? pkgName.slice(1) : pkgName;
  const slashIndex = withoutAt.indexOf("/");
  if (slashIndex <= 0 || slashIndex === withoutAt.length - 1) {
    throw new Error(`Invalid JSR package name: ${pkgName}`);
  }
  return fetchJsrVersions(
    withoutAt.slice(0, slashIndex),
    withoutAt.slice(slashIndex + 1),
  );
}

async function checkUpgrade(
  name: string,
  specifier: string,
  cutoffDate: Date,
): Promise<UpgradeResult> {
  const registry = specifier.startsWith("npm:") ? "npm" : "jsr";
  const base: UpgradeResult = {
    currentSpec: specifier,
    currentVersion: null,
    error: null,
    name,
    newPublishedAt: null,
    newVersion: null,
    registry,
    skippedNewer: null,
  };

  const parsedSpecifier = parsePackageSpecifier(specifier);
  if ("error" in parsedSpecifier) {
    return { ...base, error: parsedSpecifier.error };
  }
  const { pkgName, versionRange } = parsedSpecifier;

  const parsed = parseVersionSpec(versionRange);
  if (!parsed) {
    return { ...base, error: `can't parse version spec: ${versionRange}` };
  }
  const withVersion: UpgradeResult = {
    ...base,
    currentVersion: parsed.version,
  };

  try {
    const allVersions = await fetchVersionsFor(registry, pkgName);

    // Sort all stable versions descending — no semver range filtering,
    // we want the latest version overall (like `deno outdated --update --latest`)
    const sorted = allVersions.toSorted((a, b) =>
      compareVersions(b.version, a.version),
    );

    const latest = sorted[0];
    if (latest === undefined) {
      return { ...withVersion, error: "no versions found" };
    }

    // Latest version that's old enough
    const safe = sorted.find((entry) => entry.publishedAt <= cutoffDate);

    if (!safe || compareVersions(safe.version, parsed.version) <= 0) {
      // Already at or ahead of the latest safe version
      return withVersion;
    }

    return {
      ...withVersion,
      newPublishedAt: safe.publishedAt,
      newVersion: safe.version,
      // Note if we skipped a newer version because it's too fresh
      skippedNewer: latest.version !== safe.version ? latest.version : null,
    };
  } catch (e) {
    return { ...withVersion, error: errorMessage(e) };
  }
}

const hasUpgrade = (result: UpgradeResult): result is AvailableUpgrade => {
  if ((result.newVersion === null) !== (result.newPublishedAt === null)) {
    throw new Error(`Incomplete upgrade result for ${result.name}`);
  }
  return result.newVersion !== null;
};

async function main() {
  const { dryRun, minAgeDays } = parseCliArgs();
  const cutoffDate = new Date(Date.now() - minAgeDays * 24 * 60 * 60 * 1000);

  console.log(
    `\nSafe upgrade: only versions published before ${cutoffDate
      .toISOString()
      .slice(0, 10)} (${minAgeDays}+ days old)`,
  );
  if (dryRun) console.log("DRY RUN — no changes will be written\n");
  else console.log("");

  const { imports } = await readParsedJson(DENO_JSON_PATH, DenoJsonSchema);

  // Collect external dependencies (npm: and jsr:)
  const deps = Object.entries(imports).filter(
    ([, spec]) => spec.startsWith("npm:") || spec.startsWith("jsr:"),
  );

  console.log(`Found ${deps.length} external dependencies to check\n`);

  const results = await Promise.all(
    deps.map(([name, spec]) => checkUpgrade(name, spec, cutoffDate)),
  );

  const upgrades = results.filter(hasUpgrade);
  const errors = results.filter((r) => r.error !== null);
  const upToDate = results.filter(
    (r) => r.newVersion === null && r.error === null,
  );

  printUpToDate(upToDate);
  printUpgrades(upgrades, minAgeDays);
  printErrors(errors);

  if (upgrades.length === 0) {
    console.log("Everything is up to date!");
  } else if (!dryRun) {
    await applyUpgrades(upgrades);
  }
}

/** Print a headed list of results, or nothing when the list is empty. */
const printResults =
  (
    heading: string,
    line: (result: UpgradeResult) => string,
  ): ((results: UpgradeResult[]) => void) =>
  (results) => {
    if (results.length === 0) return;
    console.log(`${heading} (${results.length}):`);
    for (const r of results) console.log(line(r));
    console.log("");
  };

const printUpToDate = printResults(
  "Up to date",
  (r) => `  ${r.name} @ ${r.currentVersion}`,
);

function printUpgrades(upgrades: AvailableUpgrade[], minAgeDays: number): void {
  if (upgrades.length === 0) return;
  console.log(`Upgrades available (${upgrades.length}):`);
  for (const r of upgrades) {
    const age = Math.floor(
      (Date.now() - r.newPublishedAt.getTime()) / (1000 * 60 * 60 * 24),
    );
    console.log(
      `  ${r.name}: ${r.currentVersion} -> ${r.newVersion} (${age} days old)`,
    );
    if (r.skippedNewer) {
      console.log(
        `    ⚠ skipped ${r.skippedNewer} (too recent, < ${minAgeDays} days)`,
      );
    }
  }
  console.log("");
}

const printErrors = printResults("Errors", (r) => `  ${r.name}: ${r.error}`);

async function applyUpgrades(upgrades: AvailableUpgrade[]): Promise<void> {
  const initialText = await Deno.readTextFile(DENO_JSON_PATH);
  const denoJsonText = upgrades.reduce((text, r) => {
    // Replace the full specifier, updating to ^newVersion
    const oldSpec = r.currentSpec;
    const versionPart = oldSpec.slice(oldSpec.lastIndexOf("@") + 1);
    const newSpec = oldSpec.replace(versionPart, `^${r.newVersion}`);
    return text.replace(JSON.stringify(oldSpec), JSON.stringify(newSpec));
  }, initialText);
  await Deno.writeTextFile(DENO_JSON_PATH, denoJsonText);
  console.log(`Updated deno.json with ${upgrades.length} upgrade(s)`);
  console.log("Run 'deno task precommit' to verify everything still works");
}

main();
