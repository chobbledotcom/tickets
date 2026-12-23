import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  getAdminFeatureUsage,
  setAdminFeatureEnabled,
} from "#db/admin-features.ts";
import { execute, queryOne } from "#db/client.ts";
import { CONFIG_KEYS, settings } from "#db/settings.ts";
import { sql, sqlLiteral, sqlName } from "#db/sql.ts";
import { LIVE_STATUSES } from "#payment/subscription-machine-spec.ts";
import { parseEnabledFeatures } from "#shared/admin-features.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import {
  featuresOn,
  SEEDED_FEATURE_RECORDS,
  saveAModifier,
  seedFeatureRecords,
  settingValue,
} from "#test-utils/settings.ts";

const DEFAULTS_FAULT = "test_listing_defaults_fault";

const storedFeatures = async () =>
  parseEnabledFeatures(await settingValue(CONFIG_KEYS.ENABLED_FEATURES));

const storeDisabledFeatures = async (): Promise<void> => {
  await setAdminFeatureEnabled("site", false);
};

/** One saved invoice, which is what puts the Invoices feature in use. */
const saveAnInvoice = (): Promise<unknown> =>
  execute(
    sql`INSERT INTO invoices (attendee_id, body, created, share_token, share_token_index) VALUES (1, 'enc:1:a', '2026-11-04T09:00:00.000Z', 'hyb:1:a', 'index-a')`,
  );

describeWithEnv("db > admin features", { db: true, triggers: true }, () => {
  it("reports every feature unused in an empty database", async () => {
    expect(await getAdminFeatureUsage()).toEqual(featuresOn());
  });

  it("finds every feature with saved records in one usage result", async () => {
    await seedFeatureRecords(false);

    expect(await getAdminFeatureUsage()).toEqual(
      featuresOn(
        "apiKeys",
        "attributes",
        "modifiers",
        "questions",
        "servicing",
      ),
    );
  });

  it("record inserts enable every feature backed by saved data", async () => {
    await seedFeatureRecords();

    expect(await storedFeatures()).toEqual(SEEDED_FEATURE_RECORDS);
  });

  it("record updates enable their matching features", async () => {
    await execute(sql`INSERT INTO attributes (name) VALUES ('Before')`);
    await execute(
      sql`INSERT INTO questions (text, display_type) VALUES ('Before?', 'radio')`,
    );
    await saveAModifier("Before");
    await execute(sql`INSERT INTO logistics_agents (name) VALUES ('Before')`);
    await execute(
      sql`INSERT INTO attendees (created, kind) VALUES ('2026-07-15', 'servicing')`,
    );
    await execute(
      sql`INSERT INTO listings (created, max_attendees) VALUES ('2026-07-15', 10)`,
    );
    await execute(
      sql`UPDATE settings SET value = ${JSON.stringify(parseEnabledFeatures(""))} WHERE key = ${CONFIG_KEYS.ENABLED_FEATURES}`,
    );

    await execute(sql`UPDATE attributes SET name = 'After'`);
    await execute(sql`UPDATE questions SET text = 'After?'`);
    await execute(sql`UPDATE modifiers SET name = 'After'`);
    await execute(sql`UPDATE logistics_agents SET name = 'After'`);
    await execute(sql`UPDATE attendees SET pii_blob = 'after'`);
    await execute(sql`UPDATE listings SET uses_logistics = 1`);
    await execute(sql`UPDATE listings SET recurring_price = 500`);

    expect(await storedFeatures()).toEqual(
      featuresOn(
        "attributes",
        "logistics",
        "modifiers",
        "questions",
        "servicing",
        "subscriptions",
      ),
    );
  });

  it("ordinary attendees and listings do not enable optional features", async () => {
    await storeDisabledFeatures();
    await execute(
      sql`INSERT INTO attendees (created, kind) VALUES ('2026-07-15', 'attendee')`,
    );
    await execute(
      sql`INSERT INTO listings (created, max_attendees, uses_logistics) VALUES ('2026-07-15', 10, 0)`,
    );

    expect((await storedFeatures()).servicing).toBe(false);
    expect((await storedFeatures()).logistics).toBe(false);
  });

  it("updating an ordinary attendee does not enable Servicing", async () => {
    await storeDisabledFeatures();
    await execute(
      sql`INSERT INTO attendees (created, kind) VALUES ('2026-07-15', 'attendee')`,
    );

    await execute(sql`UPDATE attendees SET pii_blob = 'after'`);

    expect((await storedFeatures()).servicing).toBe(false);
  });

  it("updating an ordinary listing does not enable Logistics", async () => {
    await storeDisabledFeatures();
    await execute(
      sql`INSERT INTO listings (created, max_attendees, uses_logistics) VALUES ('2026-07-15', 10, 0)`,
    );

    await execute(sql`UPDATE listings SET uses_logistics = 0`);

    expect((await storedFeatures()).logistics).toBe(false);
  });

  it("counts a logistics agent as logistics use", async () => {
    await execute(sql`INSERT INTO logistics_agents (name) VALUES ('Van')`);
    expect((await getAdminFeatureUsage()).logistics).toBe(true);
  });

  it("counts a logistics listing as logistics use", async () => {
    await execute(
      sql`INSERT INTO listings (created, max_attendees, uses_logistics) VALUES ('2026-07-15', 10, 1)`,
    );
    expect((await getAdminFeatureUsage()).logistics).toBe(true);
  });

  it("counts a recurring listing as subscriptions use", async () => {
    await execute(
      sql`INSERT INTO listings (created, max_attendees, recurring_price) VALUES ('2026-07-15', 10, 500)`,
    );
    expect((await getAdminFeatureUsage()).subscriptions).toBe(true);
  });

  it("counts each live subscription as subscriptions use", async () => {
    for (const status of LIVE_STATUSES) {
      await execute(
        sql`INSERT OR REPLACE INTO listing_attendees (id, attendee_id, listing_id, subscription_id, subscription_status) VALUES (1, 1, 1, 'sub_1', ${status})`,
      );
      expect([status, (await getAdminFeatureUsage()).subscriptions]).toEqual([
        status,
        true,
      ]);
    }
  });

  it("does not count an ended subscription as subscriptions use", async () => {
    await setAdminFeatureEnabled("subscriptions", false);
    for (const status of ["canceled", "incomplete_expired"]) {
      await execute(
        sql`INSERT OR REPLACE INTO listing_attendees (id, attendee_id, listing_id, subscription_id, subscription_status) VALUES (1, 1, 1, 'sub_1', ${status})`,
      );
      expect([status, (await getAdminFeatureUsage()).subscriptions]).toEqual([
        status,
        false,
      ]);
      expect((await storedFeatures()).subscriptions).toBe(false);
    }
  });

  it("turns Subscriptions off once every subscription has ended", async () => {
    await setAdminFeatureEnabled("subscriptions", true);
    await execute(
      sql`INSERT INTO listing_attendees (attendee_id, listing_id, subscription_id, subscription_status) VALUES (1, 1, 'sub_1', 'canceled')`,
    );

    expect(await setAdminFeatureEnabled("subscriptions", false)).toBe(true);
    expect((await storedFeatures()).subscriptions).toBe(false);
  });

  for (const operation of ["insert", "update"]) {
    it(`re-enables Subscriptions when a live booking arrives by ${operation}`, async () => {
      await setAdminFeatureEnabled("apiKeys", true);
      await setAdminFeatureEnabled("subscriptions", true);
      if (operation === "update") {
        await execute(
          sql`INSERT INTO listing_attendees (id, attendee_id, listing_id)
            VALUES (1, 1, 1)`,
        );
      }
      expect(await setAdminFeatureEnabled("subscriptions", false)).toBe(true);
      const priorVersion = await settingValue(CONFIG_KEYS.SETTINGS_VERSION);
      await execute(
        operation === "insert"
          ? sql`INSERT INTO listing_attendees
                 (id, attendee_id, listing_id, subscription_id, subscription_status)
                 VALUES (1, 1, 1, 'sub_1', 'trialing')`
          : sql`UPDATE listing_attendees
                 SET subscription_id = 'sub_1', subscription_status = 'trialing'
                 WHERE id = 1`,
      );
      expect(await storedFeatures()).toEqual(
        featuresOn("apiKeys", "subscriptions"),
      );
      const version = String(Number(priorVersion) + 1);
      expect(await settingValue(CONFIG_KEYS.SETTINGS_VERSION)).toBe(version);
      await execute(
        sql`UPDATE listing_attendees SET subscription_status = 'active' WHERE id = 1`,
      );
      expect(await settingValue(CONFIG_KEYS.SETTINGS_VERSION)).toBe(version);
      expect(await setAdminFeatureEnabled("subscriptions", false)).toBe(false);
    });
  }

  it("refuses to turn Subscriptions off while one still charges", async () => {
    await setAdminFeatureEnabled("subscriptions", true);
    await execute(
      sql`INSERT INTO listing_attendees (attendee_id, listing_id, subscription_id, subscription_status) VALUES (1, 1, 'sub_1', 'past_due')`,
    );

    expect(await setAdminFeatureEnabled("subscriptions", false)).toBe(false);
    expect((await storedFeatures()).subscriptions).toBe(true);
  });

  it("enables one feature without changing the others", async () => {
    await setAdminFeatureEnabled("modifiers", true);
    expect(settings.features).toEqual(featuresOn("modifiers"));
    const stored = await settingValue(CONFIG_KEYS.ENABLED_FEATURES);
    expect(stored.startsWith("{")).toBe(true);
    expect(JSON.parse(stored)).toEqual(settings.features);
  });

  it("keeps both features when two enables overlap", async () => {
    await Promise.all([
      setAdminFeatureEnabled("money", true),
      setAdminFeatureEnabled("modifiers", true),
    ]);
    expect(settings.features).toEqual(featuresOn("modifiers", "money"));
  });

  it("bumps the settings version when a feature changes", async () => {
    await setAdminFeatureEnabled("money", true);
    const before = Number(await settingValue(CONFIG_KEYS.SETTINGS_VERSION));
    await setAdminFeatureEnabled("money", false);
    const after = Number(await settingValue(CONFIG_KEYS.SETTINGS_VERSION));
    expect(after).toBe(before + 1);
    expect(settings.features.money).toBe(false);
  });

  it("does not bump the settings version when the feature choice already matches", async () => {
    await setAdminFeatureEnabled("money", true);
    const before = await settingValue(CONFIG_KEYS.SETTINGS_VERSION);

    expect(await setAdminFeatureEnabled("money", true)).toBe(true);
    expect(await settingValue(CONFIG_KEYS.SETTINGS_VERSION)).toBe(before);
  });

  it("syncs a Logistics disable into the feature caches", async () => {
    await setAdminFeatureEnabled("money", true);
    await setAdminFeatureEnabled("logistics", true);
    settings.invalidateCache();
    await settings.loadKeys([CONFIG_KEYS.ENABLED_FEATURES]);

    await setAdminFeatureEnabled("logistics", false);

    const stored = await settingValue(CONFIG_KEYS.ENABLED_FEATURES);
    expect(settings.getCachedRaw(CONFIG_KEYS.ENABLED_FEATURES)).toBe(stored);
    expect(settings.features).toEqual(featuresOn("money"));
  });

  it("syncs cleaned Logistics defaults into the snapshot", async () => {
    await settings.update.listingDefaults({
      hidden: true,
      usesLogistics: true,
    });
    await setAdminFeatureEnabled("logistics", true);

    await setAdminFeatureEnabled("logistics", false);

    expect(settings.listingDefaults).toEqual({ hidden: true });
  });

  it("does not disable a feature that has saved records", async () => {
    await setAdminFeatureEnabled("modifiers", true);
    await saveAModifier();

    expect(await setAdminFeatureEnabled("modifiers", false)).toBe(false);
    expect((await storedFeatures()).modifiers).toBe(true);
  });

  it("an invoice puts the Invoices feature in use", async () => {
    await saveAnInvoice();

    expect((await getAdminFeatureUsage()).invoices).toBe(true);
  });

  it("does not disable Invoices while one is saved", async () => {
    await setAdminFeatureEnabled("invoices", true);
    await saveAnInvoice();

    expect(await setAdminFeatureEnabled("invoices", false)).toBe(false);
    expect((await storedFeatures()).invoices).toBe(true);
  });

  it("re-enables a feature when its first record arrives after disable", async () => {
    await setAdminFeatureEnabled("modifiers", true);
    expect(await setAdminFeatureEnabled("modifiers", false)).toBe(true);
    await saveAModifier();

    expect(
      parseEnabledFeatures(await settingValue(CONFIG_KEYS.ENABLED_FEATURES))
        .modifiers,
    ).toBe(true);
  });

  it("refuses to turn Logistics off while a listing still uses it", async () => {
    await setAdminFeatureEnabled("logistics", true);
    await execute(
      sql`INSERT INTO listings (created, max_attendees, uses_logistics) VALUES ('2026-07-15', 10, 1)`,
    );

    expect(await setAdminFeatureEnabled("logistics", false)).toBe(false);
    expect((await storedFeatures()).logistics).toBe(true);
  });

  it("clears the stored Logistics listing default, not just the snapshot", async () => {
    await settings.update.listingDefaults({
      hidden: true,
      usesLogistics: true,
    });
    await setAdminFeatureEnabled("logistics", true);
    const before = await settingValue(CONFIG_KEYS.LISTING_DEFAULTS);

    expect(await setAdminFeatureEnabled("logistics", false)).toBe(true);

    // The stored value itself has to move: reading it back through a fresh
    // cache is what proves the default was rewritten and not only forgotten
    // in memory.
    expect(await settingValue(CONFIG_KEYS.LISTING_DEFAULTS)).not.toBe(before);
    settings.invalidateCache();
    await settings.loadKeys([CONFIG_KEYS.LISTING_DEFAULTS]);
    expect(settings.listingDefaults).toEqual({ hidden: true });
  });

  it("tries again when the listing defaults move under the disable", async () => {
    // Two different stored defaults, both real: the disable reads the first,
    // and the second lands before its write. Its write is guarded on the
    // value it read, so it is refused, and it must read the moved value and
    // try again rather than reporting a refusal.
    await settings.update.listingDefaults({
      hidden: true,
      usesLogistics: true,
    });
    const read = await settingValue(CONFIG_KEYS.LISTING_DEFAULTS);
    await settings.update.listingDefaults({ usesLogistics: true });
    const moved = await settingValue(CONFIG_KEYS.LISTING_DEFAULTS);
    await execute(
      sql`UPDATE settings SET value = ${read} WHERE key = ${CONFIG_KEYS.LISTING_DEFAULTS}`,
    );
    settings.invalidateCache();
    await setAdminFeatureEnabled("logistics", true);

    // Statements run in the order they are handed to the database, so this
    // one lands after the disable's read of the defaults and before its
    // write — the move it has to survive.
    const disabling = setAdminFeatureEnabled("logistics", false);
    await execute(
      sql`UPDATE settings SET value = ${moved} WHERE key = ${CONFIG_KEYS.LISTING_DEFAULTS}`,
    );

    expect(await disabling).toBe(true);
    expect((await storedFeatures()).logistics).toBe(false);
    settings.invalidateCache();
    await settings.loadKeys([CONFIG_KEYS.LISTING_DEFAULTS]);
    // The moved value is the one that was cleaned, so the retry worked from
    // what it re-read rather than from the value it first saw.
    expect(settings.listingDefaults).toEqual({});
  });

  it("a write refused for another reason is not read as a defaults clash", async () => {
    await settings.update.listingDefaults({
      hidden: true,
      usesLogistics: true,
    });
    await setAdminFeatureEnabled("logistics", true);

    await withDbFault(
      sql`CREATE TRIGGER ${sqlName(DEFAULTS_FAULT)}
        BEFORE UPDATE ON settings
        WHEN NEW.key = ${sqlLiteral(CONFIG_KEYS.LISTING_DEFAULTS)}
        BEGIN
          SELECT RAISE(ABORT, 'listing defaults are not writable');
        END`,
      DEFAULTS_FAULT,
      async () => {
        await expect(
          setAdminFeatureEnabled("logistics", false),
        ).rejects.toThrow("listing defaults are not writable");
      },
    );
    expect((await storedFeatures()).logistics).toBe(true);
  });

  it("rejects malformed stored feature JSON after a field write", async () => {
    await execute(
      sql`INSERT OR REPLACE INTO settings (key, value) VALUES (${CONFIG_KEYS.ENABLED_FEATURES}, ${'{"money":false,"attributes":"false"}'})`,
    );

    await expect(setAdminFeatureEnabled("money", true)).rejects.toThrow(
      "Stored value does not match its schema",
    );
  });

  it("rolls back a feature record when the stored feature setting is invalid", async () => {
    for (const stored of ["not json", "[]", '{"attributes":"false"}']) {
      await execute(
        sql`INSERT OR REPLACE INTO settings (key, value) VALUES (${CONFIG_KEYS.ENABLED_FEATURES}, ${stored})`,
      );

      await expect(
        execute(sql`INSERT INTO attributes (name) VALUES ('Level')`),
      ).rejects.toThrow("enabled feature setting is invalid");
      expect(
        await queryOne(sql`SELECT id FROM attributes WHERE name = 'Level'`),
      ).toBeNull();
    }
  });

  it("rolls back Logistics cleanup when the stored feature setting is invalid", async () => {
    await settings.update.listingDefaults({
      hidden: true,
      usesLogistics: true,
    });
    const defaultsBefore = await settingValue(CONFIG_KEYS.LISTING_DEFAULTS);
    const featuresBefore = '{"attributes":"false","logistics":"true"}';
    await execute(
      sql`INSERT OR REPLACE INTO settings (key, value) VALUES (${CONFIG_KEYS.ENABLED_FEATURES}, ${featuresBefore})`,
    );

    await expect(setAdminFeatureEnabled("logistics", false)).rejects.toThrow(
      "Stored value does not match its schema",
    );
    expect(await settingValue(CONFIG_KEYS.LISTING_DEFAULTS)).toBe(
      defaultsBefore,
    );
    expect(await settingValue(CONFIG_KEYS.ENABLED_FEATURES)).toBe(
      featuresBefore,
    );
  });

  it("keeps unrelated snapshot settings intact when disabling Logistics", async () => {
    await setAdminFeatureEnabled("logistics", true);
    const publicKeyBefore = settings.publicKey;
    expect(publicKeyBefore).not.toBe("");

    expect(await setAdminFeatureEnabled("logistics", false)).toBe(true);

    expect(settings.publicKey).toBe(publicKeyBefore);
  });
});
