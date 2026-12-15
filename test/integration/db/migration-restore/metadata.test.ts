/**
 * Fast checks on the metadata that every registered migration declares.
 */
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { paymentTables } from "#db/migrations/schema/payments/index.ts";
import type { SchemaRequirement } from "#db/migrations/types.ts";
import { sortStrings } from "#fp";
import {
  MIGRATIONS,
  migrationById,
} from "#test/integration/db/migration-restore/helpers.ts";

// The restore suite drops only declared objects. An omitted table would
// already exist on the test database, but not on a site before the upgrade.
const ownership = {
  "2026-06-19_built_sites_last_pruned": {},
  "2026-06-20_contact_booking_counts": {
    columns: {
      contact_preferences: ["public_booking_count", "admin_booking_count"],
    },
  },
  "2026-06-22_drop_listing_attendee_refunded": {},
  "2026-06-24_built_sites_updates": { columns: { built_sites: ["updates"] } },
  "2026-07-01_listing_prices": {
    indexes: ["idx_listing_prices_key", "idx_listing_prices_listing"],
    newTables: ["listing_prices"],
  },
  "2026-07-15_checkout_stages": {
    indexes: [
      "idx_checkout_stages_attendee_id",
      "idx_checkout_stages_state_created_at",
    ],
    newTables: ["checkout_stages"],
  },
  "2026-07-16_drop_checkout_stage_revisions": {
    absentTables: ["checkout_stage_revisions"],
  },
  "2026-07-18_drop_built_sites_last_pruned": {},
  "2026-07-19_maintenance_checkpoint": {
    columns: { maintenance_tasks: ["checkpoint"] },
  },
  "2026-07-21_activity_backfill_complete": {},
  "2026-07-22_maintenance_completion": {
    columns: { maintenance_tasks: ["completed_at"] },
  },
  "2026-07-26_payment_records": {
    indexes: sortStrings(
      paymentTables.flatMap(([, table]) =>
        (table.indexes ?? []).map((index) => index.name),
      ),
    ),
    newTables: paymentTables.map(([name]) => name),
  },
  "2026-08-04_login_attempt_stamp": {
    columns: { login_attempts: ["last_attempt"] },
    indexes: ["idx_login_attempts_last_attempt"],
  },
  "2026-08-18_sumup_recovery_state": {
    columns: { sumup_checkouts: ["next_check_at", "recovery_state"] },
    indexes: ["idx_sumup_checkouts_next_check"],
  },
  "2026-09-14_group_show_hidden_listings": {
    columns: { groups: ["show_hidden_listings"] },
  },
  "2026-09-15_group_scan_checks_in_all_listings": {
    columns: { groups: ["scan_checks_in_all_listings"] },
  },
  "2026-09-28_answers_at_booking": {
    indexes: ["idx_answers_at_booking_unique"],
    newTables: ["answers_at_booking"],
  },
  "2026-09-30_checked_in_count": {},
  "2026-10-01_square_link_ends": {
    indexes: ["idx_square_link_ends_next_attempt"],
    newTables: ["square_link_ends"],
  },
  "2026-10-05_listing_min_quantity": {
    columns: { listings: ["min_quantity"] },
  },
  "2026-10-19_site_page_hidden": { columns: { site_pages: ["hidden"] } },
  "2026-10-20_processed_scan_operations": {
    indexes: ["idx_processed_scan_operations_delivery"],
    newTables: ["processed_scan_operations"],
  },
  "2026-11-22_checkout_bundles": {
    indexes: ["idx_checkout_bundles_created_at"],
    newTables: ["checkout_bundles"],
  },
} satisfies Record<string, SchemaRequirement>;

const declaredRequirementNames = (req: SchemaRequirement): string[] => [
  ...(req.newTables ?? []),
  ...(req.indexes ?? []),
  ...(req.triggers ?? []),
  ...(req.absentTables ?? []),
  ...Object.entries(req.columns ?? {}).flatMap(([table, cols]) => [
    table,
    ...cols,
  ]),
];

describe("db > migration metadata", () => {
  it("declares every object that each historical upgrade must restore", () => {
    for (const [id, expected] of Object.entries(ownership)) {
      expect(migrationById(id).requires, id).toEqual(expected);
    }
  });

  it("declares a non-empty unique id, description, and required object names for every migration", () => {
    const ids = MIGRATIONS.map((migration) => migration.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const migration of MIGRATIONS) {
      expect(migration.id.trim().length, migration.id).toBeGreaterThan(0);
      expect(
        migration.description.trim().length,
        `${migration.id} description`,
      ).toBeGreaterThan(0);
      if (!migration.requires) continue;
      for (const name of declaredRequirementNames(migration.requires)) {
        expect(name.trim().length, `${migration.id} requires`).toBeGreaterThan(
          0,
        );
      }
    }
  });
});
