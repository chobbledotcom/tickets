import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { enabledFeaturesAreValidSql } from "#db/admin-feature-sql.ts";
import { execute, executeBatch, getDb } from "#db/client.ts";
import subscriptions from "#db/migrations/2026-11-10_subscriptions.ts";
import liveSubscriptionFeature from "#db/migrations/2026-12-28_live_subscription_feature.ts";
import { LIVE_BOOKING_TRIGGER_NAMES } from "#db/migrations/schema/admin-feature-triggers.ts";
import {
  applySchemaChanges,
  syncIndexes,
  syncTriggers,
} from "#db/migrations/schema-sync.ts";
import { sql, sqlName, sqlNames } from "#db/sql.ts";
import { parseEnabledFeatures } from "#shared/admin-features.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  buildMigrationContext,
  runUpgradeFromRelease,
  settingsValueOrNull,
} from "#test-utils/migrations.ts";

const context = buildMigrationContext({
  applySchemaChanges,
  syncIndexes,
  syncTriggers,
});
const TRIGGERS = [
  "trg_admin_feature_subscriptions_listings_insert",
  "trg_admin_feature_subscriptions_listings_update",
];
const BOOKING_COLUMNS = [
  "recurring_price",
  "recurring_tax",
  "recurring_interval",
  "subscription_id",
  "subscription_status",
];

const dropLiveBookingTriggers = () =>
  LIVE_BOOKING_TRIGGER_NAMES.map(
    (name) => sql`DROP TRIGGER IF EXISTS ${sqlName(name)}`,
  );

const seedBeforeLiveBookingGuard = (status: string, features: string) =>
  executeBatch([
    ...dropLiveBookingTriggers(),
    sql`INSERT OR REPLACE INTO settings (key, value)
      VALUES (${CONFIG_KEYS.ENABLED_FEATURES}, ${features})`,
    sql`INSERT INTO listing_attendees
      (attendee_id, listing_id, subscription_id, subscription_status)
      VALUES (1, 1, 'sub_1', ${status})`,
  ]);

/** Remove the dependent indexes before the subscription columns. */
const removeSubscriptions = (): Promise<unknown> =>
  executeBatch([
    sql`DROP INDEX idx_listing_attendees_subscription`,
    sql`DROP INDEX idx_listing_attendees_subscribed_id`,
    ...TRIGGERS.map((name) => sql`DROP TRIGGER ${sqlName(name)}`),
    ...dropLiveBookingTriggers(),
    ...["recurring_price", "recurring_interval"].map(
      (column) => sql`ALTER TABLE listings DROP COLUMN ${sqlName(column)}`,
    ),
    ...BOOKING_COLUMNS.map(
      (column) =>
        sql`ALTER TABLE listing_attendees DROP COLUMN ${sqlName(column)}`,
    ),
  ]);

describeWithEnv("db > migrations > subscriptions", { db: true }, () => {
  it("starts every stored listing and booking row with no subscription", async () => {
    await executeBatch([
      sql`INSERT INTO listings (id, created, max_attendees) VALUES (9101, '2026-11-01', 5)`,
      sql`INSERT INTO listing_attendees (attendee_id, listing_id) VALUES (1, 9101)`,
    ]);
    await removeSubscriptions();

    await subscriptions(context).up();

    const listing = await getDb().execute(
      sql`SELECT recurring_price, recurring_interval FROM listings WHERE id = 9101`,
    );
    expect({ ...listing.rows[0] }).toEqual({
      recurring_interval: "",
      recurring_price: 0,
    });
    const booking = await getDb().execute(
      sql`SELECT ${sqlNames(BOOKING_COLUMNS)} FROM listing_attendees WHERE listing_id = 9101`,
    );
    expect({ ...booking.rows[0] }).toEqual({
      recurring_interval: "",
      recurring_price: 0,
      recurring_tax: 0,
      subscription_id: "",
      subscription_status: "",
    });
    const triggers = await getDb().execute(
      sql`SELECT name FROM sqlite_master
        WHERE type = 'trigger' AND tbl_name = 'listings'
          AND name LIKE 'trg_admin_feature_subscriptions_%' ORDER BY name`,
    );
    expect(triggers.rows.map((row) => row.name)).toEqual(TRIGGERS);
  });

  it("turns the subscriptions feature off in a feature list saved before it existed", async () => {
    const before = { ...parseEnabledFeatures(""), apiKeys: true };
    const { subscriptions: _absent, ...saved } = before;
    await execute(
      sql`INSERT OR REPLACE INTO settings (key, value) VALUES (${CONFIG_KEYS.ENABLED_FEATURES}, ${JSON.stringify(saved)})`,
    );
    await removeSubscriptions();

    await subscriptions(context).up();

    const stored = await getDb().execute(
      sql`SELECT value, ${enabledFeaturesAreValidSql(sql`value`)} AS valid
              FROM settings WHERE key = ${CONFIG_KEYS.ENABLED_FEATURES}`,
    );
    const [row] = stored.rows;
    expect([JSON.parse(String(row?.value)), row?.valid]).toEqual([
      { ...before, subscriptions: false },
      1,
    ]);
  });

  it("repairs a disabled feature on startup and does not rewrite it on replay", async () => {
    const saved = { ...parseEnabledFeatures(""), apiKeys: true };
    await seedBeforeLiveBookingGuard("trialing", JSON.stringify(saved));
    const repair = liveSubscriptionFeature(context);
    await runUpgradeFromRelease(
      "Check out and return reserved stock units.",
      repair.id,
    );
    const version = await settingsValueOrNull(CONFIG_KEYS.SETTINGS_VERSION);
    const features = await settingsValueOrNull(CONFIG_KEYS.ENABLED_FEATURES);
    expect(parseEnabledFeatures(features ?? "")).toEqual({
      ...saved,
      subscriptions: true,
    });
    await repair.up();
    expect(await settingsValueOrNull(CONFIG_KEYS.SETTINGS_VERSION)).toBe(
      version,
    );
    expect(await settingsValueOrNull(CONFIG_KEYS.ENABLED_FEATURES)).toBe(
      features,
    );
  });

  it("leaves a disabled feature off when the only subscription has ended", async () => {
    const saved = JSON.stringify(parseEnabledFeatures(""));
    await seedBeforeLiveBookingGuard("canceled", saved);
    const version = await settingsValueOrNull(CONFIG_KEYS.SETTINGS_VERSION);
    await liveSubscriptionFeature(context).up();
    expect(await settingsValueOrNull(CONFIG_KEYS.ENABLED_FEATURES)).toBe(saved);
    expect(await settingsValueOrNull(CONFIG_KEYS.SETTINGS_VERSION)).toBe(
      version,
    );
  });
});
