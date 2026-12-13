/**
 * Populated fixture seeding and survival checks for the migration chain.
 *
 * The chain test writes one fixture at the current schema, winds the schema
 * back, and checks each boundary as migrations replay forward.
 */
import { expect } from "@std/expect";
import { type SqlStatement, sql } from "#db/sql.ts";
import {
  executeWriteBatch,
  migrationIndex,
  scalar,
  tableColumns,
} from "#test/integration/db/migration-restore/helpers.ts";

export const seedPopulatedMigrationFixture = () =>
  executeWriteBatch([
    sql`INSERT INTO groups (id, slug, slug_index, name, description, max_attendees)
     VALUES (901, 'migration-group', 'group-index', 'Migration Group', 'historic group', 50)`,
    sql`INSERT INTO listings (id, created, max_attendees, name, slug, slug_index, unit_price, max_quantity, listing_type, date, location, customisable_days, uses_logistics)
     VALUES (902, '2024-01-01T00:00:00Z', 25, 'migration-listing', 'migration-listing', 'listing-index', 1200, 4, 'standard', '2024-02-01', 'Town Hall', 1, 1)`,
    sql`INSERT INTO attendees (id, created, checked_in, ticket_token_index, pii_blob, status_id, split_logistics_agents, phone_index)
     VALUES (903, '2024-01-02T00:00:00Z', '', 'ticket-index', '{"name":"Migration Guest"}', 1, 1, 'phone-index')`,
    sql`INSERT INTO listing_attendees (id, listing_id, attendee_id, start_at, end_at, quantity, checked_in, start_agent_id, end_agent_id, start_time, end_time, start_done, end_done)
     VALUES (904, 902, 903, '2024-02-01T10:00:00Z', '2024-02-01T12:00:00Z', 2, 1, NULL, NULL, '10:00', '12:00', 1, 0)`,
    sql`INSERT INTO processed_payments (payment_session_id, attendee_id, processed_at, ticket_tokens, failure_data)
     VALUES ('payment-session', 903, '2024-01-02T00:10:00Z', 'ticket-token', '{"code":"card_declined"}')`,
    sql`INSERT INTO activity_log (id, created, listing_id, message, attendee_id)
     VALUES (905, '2024-01-02T00:15:00Z', 902, 'fixture activity', 903)`,
    sql`INSERT INTO sumup_checkouts (reference_index, wrapped_key, metadata, sumup_id, created_at)
     VALUES ('sumup-reference', 'wrapped', '{"attendeeId":903}', 'sumup-id', '2024-01-02T00:20:00Z')`,
    sql`INSERT INTO sumup_checkouts (reference_index, wrapped_key, metadata, sumup_id, created_at)
     VALUES ('sumup-staged', 'wrapped', '{"attendeeId":903}', '', '2024-01-02T00:21:00Z')`,
    sql`INSERT INTO questions (id, text, sort_order, display_type, assign_all)
     VALUES (906, 'Meal choice?', 7, 'select', 1)`,
    sql`INSERT INTO modifiers (id, name, calc_kind, calc_value, direction, active, trigger, code, code_index, scope, stock, max_per_order, min_subtotal, min_visits)
     VALUES (907, 'VIP uplift', 'fixed', 5, 'increase', 1, 'answer', '', NULL, 'listing', 20, 2, 1000, 1)`,
    sql`INSERT INTO answers (id, question_id, text, sort_order, modifier_id)
     VALUES (908, 906, 'Vegetarian', 3, 907)`,
    sql`INSERT INTO listing_questions (id, listing_id, question_id, sort_order)
     VALUES (909, 902, 906, 4)`,
    sql`INSERT INTO attendee_answers (id, attendee_id, answer_id, question_id)
     VALUES (910, 903, 908, 906)`,
    sql`INSERT INTO modifier_listings (modifier_id, listing_id)
     VALUES (907, 902)`,
    sql`INSERT INTO modifier_groups (modifier_id, group_id)
     VALUES (907, 901)`,
    sql`INSERT INTO modifier_usages (id, modifier_id, attendee_id, quantity, amount_applied, created)
     VALUES (911, 907, 903, 2, 500, '2024-01-02T00:25:00Z')`,
    sql`INSERT INTO holidays (id, name, start_date, end_date)
     VALUES (912, 'Fixture holiday', '2024-03-01', '2024-03-03')`,
    sql`INSERT INTO built_sites (id, site_data, assignable, assigned_attendee_id, assigned_listing_id, created, renewal_token_index, read_only_from)
     VALUES (913, '{"site":"fixture"}', 1, 903, 902, '2024-01-03T00:00:00Z', 'renewal-index', '')`,
    sql`INSERT INTO email_templates (id, subject, body)
     VALUES (914, 'Fixture subject', 'Fixture body')`,
    sql`INSERT INTO sms_messages (id, attendee_id, listing_id, provider_id, created)
     VALUES (915, 903, 902, 'provider-message', '2024-01-03T00:05:00Z')`,
    sql`INSERT INTO processed_sms_inbound (webhook_id, created)
     VALUES ('sms-webhook', '2024-01-03T00:06:00Z')`,
    sql`INSERT INTO contact_preferences (contact_hash, unsubscribed, visits, stats_blob, last_activity)
     VALUES ('contact-hash', 1, 5, '{}', 1700000000)`,
    sql`INSERT INTO login_attempts (ip, attempts, locked_until, last_attempt)
     VALUES ('fixture-ip', 2, NULL, 1700000000000)`,
    sql`INSERT INTO site_pages (id, slug, slug_index, name)
     VALUES (916, 'fixture-page', 'fixture-page-index', 'Fixture Page')`,
  ]);

/** Assert that a query finds the one fixture row it looks for. */
const expectFixtureRow = async (statement: SqlStatement): Promise<void> => {
  expect(await scalar(statement)).toBe(1);
};

type BoundaryState = {
  kept: (id: string) => boolean;
  ran: (id: string) => boolean;
  upgradedAcross: (id: string) => boolean;
};

type FixtureRowCheck = {
  query: SqlStatement;
  when?: (state: BoundaryState) => boolean;
};

type DroppedColumnCheck = {
  column: string;
  table: string;
  when: (state: BoundaryState) => boolean;
};

const FIXTURE_ROW_CHECKS: readonly FixtureRowCheck[] = [
  {
    query: sql`SELECT COUNT(*) AS value FROM listings WHERE id = 902 AND name = 'migration-listing'`,
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM listings WHERE id = 902 AND booked_quantity = 2 AND tickets_count = 1`,
    when: ({ ran }) => ran("2026-06-16_listing_aggregates"),
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM listing_attendees WHERE id = 904 AND listing_id = 902 AND attendee_id = 903 AND quantity = 2`,
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM attendees WHERE id = 903 AND ticket_token_index = 'ticket-index'`,
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM activity_log WHERE id = 905 AND listing_id = 902 AND message = 'fixture activity'`,
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM activity_log WHERE id = 905 AND attendee_id = 903`,
    when: ({ kept }) => kept("2026-06-14_attendee_statuses"),
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM groups WHERE id = 901 AND slug_index = 'group-index'`,
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM built_sites WHERE id = 913 AND assigned_listing_id = 902 AND assigned_attendee_id = 903`,
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM questions WHERE id = 906 AND text = 'Meal choice?'`,
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM answers WHERE id = 908 AND question_id = 906`,
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM answers WHERE id = 908 AND times_selected = 1`,
    when: ({ ran }) => ran("2026-06-19_answer_aggregates"),
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM attendee_answers WHERE id = 910 AND attendee_id = 903 AND answer_id = 908`,
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM modifier_usages WHERE id = 911 AND modifier_id = 907 AND attendee_id = 903`,
    when: ({ kept }) => kept("2026-06-16_modifiers"),
  },
  // Only the trigger-maintained counts stay stored; revenue projects from
  // the transfers ledger, and this fixture posts no modifier legs.
  {
    query: sql`SELECT COUNT(*) AS value FROM modifiers WHERE id = 907 AND total_uses = 2 AND usage_count = 1`,
    when: ({ kept }) => kept("2026-06-17_modifier_aggregates"),
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM contact_preferences WHERE contact_hash = 'contact-hash' AND public_booking_count = 5 AND admin_booking_count = 0`,
    when: ({ kept, upgradedAcross }) =>
      kept("2026-06-18_contact_preferences") &&
      upgradedAcross("2026-06-20_contact_booking_counts"),
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM built_sites WHERE id = 913 AND updates = 'release'`,
    when: ({ ran }) => ran("2026-06-24_built_sites_updates"),
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM listing_prices WHERE listing_id = 902 AND price_type = 'base' AND price_id = '' AND unit_price = 1200`,
    when: ({ upgradedAcross }) => upgradedAcross("2026-07-01_listing_prices"),
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM maintenance_tasks WHERE name = 'activity_log_backfill' AND next_run_at = 0 AND checkpoint = 'complete'`,
    when: ({ kept, upgradedAcross }) =>
      kept("2026-07-18_maintenance_tasks") &&
      upgradedAcross("2026-07-21_activity_backfill_complete"),
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM maintenance_tasks WHERE name = 'activity_log_backfill' AND checkpoint = 'complete' AND completed_at > 0`,
    when: ({ kept, upgradedAcross }) =>
      kept("2026-07-18_maintenance_tasks") &&
      upgradedAcross("2026-07-22_maintenance_completion"),
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM login_attempts WHERE ip = 'fixture-ip' AND last_attempt > 0`,
    when: ({ ran }) => ran("2026-08-04_login_attempt_stamp"),
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM sumup_checkouts WHERE reference_index = 'sumup-reference' AND recovery_state = 'waiting' AND next_check_at IS NOT NULL`,
    when: ({ upgradedAcross }) =>
      upgradedAcross("2026-08-18_sumup_recovery_state"),
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM sumup_checkouts WHERE reference_index = 'sumup-staged' AND recovery_state = 'staged' AND next_check_at IS NULL`,
    when: ({ upgradedAcross }) =>
      upgradedAcross("2026-08-18_sumup_recovery_state"),
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM groups WHERE id = 901 AND show_hidden_listings = 1`,
    when: ({ ran }) => ran("2026-09-14_group_show_hidden_listings"),
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM groups WHERE id = 901 AND scan_checks_in_all_listings = 0`,
    when: ({ ran }) => ran("2026-09-15_group_scan_checks_in_all_listings"),
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM listing_attendees WHERE id = 904 AND checked_in = 2`,
    when: ({ upgradedAcross }) => upgradedAcross("2026-09-30_checked_in_count"),
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM listings WHERE id = 902 AND min_quantity = 1`,
    when: ({ ran }) => ran("2026-10-05_listing_min_quantity"),
  },
  {
    query: sql`SELECT COUNT(*) AS value FROM site_pages WHERE id = 916 AND hidden = 0`,
    when: ({ kept, ran }) =>
      kept("2026-07-01_site_pages") && ran("2026-10-19_site_page_hidden"),
  },
];

const DROPPED_COLUMN_CHECKS: readonly DroppedColumnCheck[] = [
  {
    column: "refunded",
    table: "listing_attendees",
    when: ({ upgradedAcross }) =>
      upgradedAcross("2026-06-22_drop_listing_attendee_refunded"),
  },
  {
    column: "last_pruned",
    table: "built_sites",
    when: ({ ran }) => ran("2026-07-18_drop_built_sites_last_pruned"),
  },
];

/**
 * Check the fixture rows at `boundaryId` against a fixture seeded at
 * `seedBoundaryId`.
 *
 * Three kinds of claim wait on a migration:
 * - a value that a migration computes from other rows is checked from the
 *   boundary where that migration ran;
 * - a value that only a migration's column holds is checked from the boundary
 *   where the column already existed when the fixture was written;
 * - a backfill or drop that only fires when the walk crosses a migration is
 *   checked only when `seedBoundaryId` precedes that migration.
 */
export const assertPopulatedFixtureSurvived = async (
  seedBoundaryId: string,
  boundaryId = seedBoundaryId,
): Promise<void> => {
  const ran = (id: string): boolean =>
    migrationIndex(boundaryId) >= migrationIndex(id);
  const kept = (id: string): boolean =>
    migrationIndex(seedBoundaryId) >= migrationIndex(id);
  const state: BoundaryState = {
    kept,
    ran,
    upgradedAcross: (id: string) => !kept(id) && ran(id),
  };

  for (const check of FIXTURE_ROW_CHECKS) {
    if (!check.when || check.when(state)) await expectFixtureRow(check.query);
  }
  for (const check of DROPPED_COLUMN_CHECKS) {
    if (check.when(state)) {
      expect((await tableColumns(check.table)).has(check.column)).toBe(false);
    }
  }
};
