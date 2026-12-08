/**
 * The toolbox every dated migration is handed, and the lazy loader that builds
 * the migrations from it.
 */

import { getDb } from "#db/client.ts";
import { once } from "#fp";

import {
  backfillAnswerAggregates,
  backfillModifierAggregates,
} from "./aggregate-backfills.ts";
import { MIGRATION_REGISTRY } from "./registry.ts";
import { EVENT_TO_LISTING_RENAME_PLAN } from "./rename-plan.ts";
import { repairLegacyRenames } from "./rename-utils.ts";
import {
  applySchemaChanges,
  backfillListingAggregates,
  recreateTable,
  syncCurrentSchema,
  syncIndexes,
  syncTriggers,
  tableExists,
  verifyCurrentAppSchema,
} from "./schema-sync.ts";
import type { Migration, MigrationContext } from "./types.ts";
import { additive, verifyRequirement } from "./verify.ts";

/**
 * Rename the legacy "event" domain to "listing". Public entrypoint so tests
 * can drive the rename directly. In production, baseline reconcile and the
 * `2026-06-14_rename_events_to_listings` migration call it as an idempotent
 * cleanup step.
 */
export const renameEventsToListings = async (): Promise<void> => {
  await repairLegacyRenames(EVENT_TO_LISTING_RENAME_PLAN);
  await applySchemaChanges();
  await syncIndexes();
};

const syncCurrentSchemaForMigration = async (): Promise<void> => {
  await syncCurrentSchema(() =>
    repairLegacyRenames(EVENT_TO_LISTING_RENAME_PLAN),
  );
};

/** Seed the default attendee status. Loaded on demand for migration,
 *  fresh-install, and restore paths. A static import pulls attendee-statuses
 *  into every cold start. */
export const ensureDefaultAttendeeStatus = async (): Promise<void> => {
  const { ensureDefaultAttendeeStatus: seedDefaultStatus } = await import(
    "#db/attendee-statuses.ts"
  );
  await seedDefaultStatus();
};

const migrationContext: MigrationContext = {
  additive,
  applySchemaChanges,
  backfillAnswerAggregates,
  backfillListingAggregates,
  backfillModifierAggregates,
  ensureDefaultAttendeeStatus,
  getDb,
  recreateTable,
  renameEventsToListings,
  syncCurrentSchema: syncCurrentSchemaForMigration,
  syncIndexes,
  syncTriggers,
  tableExists,
  verifyCurrentAppSchema,
  verifyRequirement,
};

/**
 * Load and build every migration in run order. Loaded lazily and cached after
 * the first call. Steady-state boots only check migration ids. Keeping the ~70
 * dated migrations lazy keeps them and their imports out of cold starts. They
 * load only during migrations or fresh installs.
 */
export const loadMigrations = once(async (): Promise<Migration[]> => {
  const modules = await Promise.all(
    MIGRATION_REGISTRY.map((migration) => migration.load()),
  );
  return modules.map((module) => module.default(migrationContext));
});
