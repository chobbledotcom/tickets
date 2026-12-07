#!/usr/bin/env -S deno run --allow-net --allow-env
/**
 * Diagnostic script: prints the storage zones and database regions that
 * Bunny will accept when creating a libSQL database.
 *
 * Hits the same endpoint the `bunny db create` CLI uses internally
 * (GET /database/v1/config) so the values match what the API will
 * actually accept in a create-database request body.
 *
 * Usage: BUNNY_API_KEY=... deno run --allow-net --allow-env scripts/bunny-regions.ts
 */
import { keepAndTake } from "#fp";

interface BunnyRegion {
  group: string;
  id: string;
  name: string;
}

interface BunnyConfig {
  primary_regions: BunnyRegion[];
  replica_regions: BunnyRegion[];
  storage_region_available: BunnyRegion[];
}

const apiKey = Deno.env.get("BUNNY_API_KEY");
if (!apiKey) {
  console.error("BUNNY_API_KEY is required");
  Deno.exit(1);
}

const res = await fetch("https://api.bunny.net/database/v1/config", {
  headers: { AccessKey: apiKey },
});

if (!res.ok) {
  console.error(`Bunny config endpoint failed: ${res.status}`);
  console.error(await res.text());
  Deno.exit(1);
}

const config: BunnyConfig = await res.json();

const fmt = (rs: BunnyRegion[]) =>
  rs
    .map((r) => `  ${r.id.padEnd(12)} ${r.group.padEnd(6)} ${r.name}`)
    .join("\n");

const euIds = keepAndTake(
  (region: BunnyRegion) => region.group === "EU",
  (region) => region.id,
);

const regionGroups: readonly [string, string, BunnyRegion[]][] = [
  [
    "Storage zones (use the id as `storage_region`):",
    "\nEuropean storage zone ids:",
    config.storage_region_available,
  ],
  [
    "\nPrimary regions:",
    "European primary region ids:",
    config.primary_regions,
  ],
  [
    "\nReplica regions:",
    "European replica region ids:",
    config.replica_regions,
  ],
];

for (const [heading, , regions] of regionGroups) {
  console.log(heading);
  console.log(fmt(regions));
}
for (const [, euHeading, regions] of regionGroups) {
  console.log(euHeading);
  console.log(euIds(regions));
}
