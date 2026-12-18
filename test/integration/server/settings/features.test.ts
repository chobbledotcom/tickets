/**
 * Branch cover for the feature routes, beside the story
 * `@story:settings.turning-features-on-and-off`.
 *
 * The story owns the owner's journey through the rendered pages: the list and
 * its statuses, each feature explaining itself, the choice being kept, Site
 * publishing the public site, and a feature in use offering no choice.
 *
 * These own what a browser cannot reach or a story cannot be the only cover
 * of: who may open each address, a slug the site has no feature for, a send
 * only a crafted POST can make, the settings cache, what is left in the
 * settings table, and the races and rollback around disabling Logistics.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { setAdminFeatureEnabled } from "#db/admin-features.ts";
import { getDb, queryOne } from "#db/client.ts";
import { CONFIG_KEYS, settings } from "#db/settings.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { parseEnabledFeatures } from "#shared/admin-features.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import {
  describeAdminSettings,
  saveAModifier,
  settingValue,
  storedFeatureEnabled,
  withFeatureWriteFailure,
} from "#test-utils/settings.ts";

const expectFeatureSaved = async (
  slug: string,
  enabled: boolean,
  message: string,
): Promise<void> => {
  const path = `/admin/features/${slug}`;
  const { response } = await adminFormPost(path, {
    enabled: String(enabled),
  });
  await expectFlashRedirect(path, message)(response);
};

const IN_USE_HELP =
  "This feature is in use. Remove its saved items before you disable it.";

describeAdminSettings(() => {
  it("shows the feature table on the Site Features page", async () => {
    const html = await (await adminGet("/admin/settings/features")).text();
    expect(html).toContain('id="settings-features"');
  });

  it("treats an absent checkbox as disabled", async () => {
    const { response } = await adminFormPost("/admin/features/money", {});
    expect(response.status).toBe(302);
    expectFlash(response, "Money disabled.", true);
    expect(settings.features.money).toBe(false);
  });

  it("caches the feature setting it just wrote", async () => {
    await expectFeatureSaved("logistics", true, "Logistics enabled.");
    await settings.update.listingDefaults({
      hidden: true,
      usesLogistics: true,
    });
    expect(settings.listingDefaults.usesLogistics).toBe(true);

    await expectFeatureSaved("logistics", false, "Logistics disabled.");
    expect(settings.listingDefaults).toEqual({ hidden: true });
    expect(settings.features.logistics).toBe(false);
    const cached = settings.getCachedRaw(CONFIG_KEYS.ENABLED_FEATURES);
    if (cached === null) throw new Error("Feature setting was not cached");
    expect(parseEnabledFeatures(cached).logistics).toBe(false);
  });

  it("disables Logistics without creating a listing default", async () => {
    await expectFeatureSaved("logistics", false, "Logistics disabled.");
    expect(Object.hasOwn(settings.listingDefaults, "usesLogistics")).toBe(
      false,
    );
    expect(
      await queryOne(
        sql`SELECT value FROM settings WHERE key = ${CONFIG_KEYS.LISTING_DEFAULTS}`,
      ),
    ).toBeNull();
    expect(await storedFeatureEnabled("logistics")).toBe(false);
  });

  it("keeps listing defaults that do not use Logistics", async () => {
    await settings.update.listingDefaults({ hidden: true });
    await setAdminFeatureEnabled("logistics", true);

    await expectFeatureSaved("logistics", false, "Logistics disabled.");

    expect(settings.listingDefaults).toEqual({ hidden: true });
  });

  it("refuses the entire defaults form if Logistics turns off before the write", async () => {
    await setAdminFeatureEnabled("logistics", true);
    await settings.update.listingDefaults({ hidden: true });
    const before = await settingValue(CONFIG_KEYS.LISTING_DEFAULTS);
    const version = Number(await settingValue(CONFIG_KEYS.SETTINGS_VERSION));
    const db = getDb();
    const write = db.execute.bind(db);
    using _disable = stub(db, "execute", async (statement: SqlStatement) => {
      if (
        statement.sql.startsWith("INSERT") &&
        statement.args.includes(CONFIG_KEYS.LISTING_DEFAULTS)
      ) {
        await setAdminFeatureEnabled("logistics", false);
      }
      return write(statement);
    });
    const { response } = await adminFormPost("/admin/listing-defaults", {
      defaultHidden: "0",
      defaultUsesLogistics: "1",
    });

    expectFlash(
      response,
      "Settings changed. Reload the page and try again.",
      false,
    );
    expect(await storedFeatureEnabled("logistics")).toBe(false);
    expect(settings.listingDefaults).toEqual({ hidden: true });
    expect(settings.getCachedRaw(CONFIG_KEYS.LISTING_DEFAULTS)).toBe(before);
    expect(await settingValue(CONFIG_KEYS.LISTING_DEFAULTS)).toBe(before);
    expect(await settingValue(CONFIG_KEYS.SETTINGS_VERSION)).toBe(
      String(version + 1),
    );
  });

  it("keeps a concurrent listing-default change while disabling Logistics", async () => {
    await setAdminFeatureEnabled("logistics", true);
    await settings.update.listingDefaults({
      hidden: false,
      usesLogistics: true,
    });
    const db = getDb();
    const originalBatch = db.batch.bind(db);
    let changePending = true;
    {
      using _batchStub = stub(db, "batch", async (statements, mode) => {
        if (
          changePending &&
          JSON.stringify(statements).includes("$.logistics")
        ) {
          changePending = false;
          await settings.update.listingDefaults({
            hidden: true,
            minimumDaysBefore: 5,
            usesLogistics: true,
          });
        }
        return originalBatch(statements, mode);
      });
      await expectFeatureSaved("logistics", false, "Logistics disabled.");
    }
    settings.invalidateCache();
    await settings.loadKeys([CONFIG_KEYS.LISTING_DEFAULTS]);
    expect(settings.listingDefaults).toEqual({
      hidden: true,
      minimumDaysBefore: 5,
    });
  });

  it("fails when listing defaults keep changing during Logistics disable", async () => {
    await setAdminFeatureEnabled("logistics", true);
    await settings.update.listingDefaults({ usesLogistics: true });
    const db = getDb();
    const originalBatch = db.batch.bind(db);
    let attempts = 0;
    {
      using _batchStub = stub(db, "batch", async (statements, mode) => {
        if (JSON.stringify(statements).includes("$.logistics")) {
          attempts += 1;
          await settings.update.listingDefaults({
            hidden: attempts % 2 === 0,
            usesLogistics: true,
          });
        }
        return originalBatch(statements, mode);
      });
      await expect(setAdminFeatureEnabled("logistics", false)).rejects.toThrow(
        /^Listing defaults changed too often to disable Logistics$/,
      );
    }
    expect(attempts).toBe(8);
  });

  it("keeps the Logistics default when new use rejects disabling", async () => {
    await setAdminFeatureEnabled("logistics", true);
    await settings.update.listingDefaults({ usesLogistics: true });
    const db = getDb();
    const originalExecute = db.execute.bind(db);
    const originalBatch = db.batch.bind(db);
    let inserted = false;
    const insertUse = async (): Promise<void> => {
      inserted = true;
      await originalExecute(
        sql`INSERT INTO logistics_agents (name) VALUES ('New delivery team')`,
      );
    };
    {
      using _executeStub = stub(
        db,
        "execute",
        async (statement: SqlStatement) => {
          const result = await originalExecute(statement);
          const sql = statement.sql;
          if (
            !inserted &&
            sql.startsWith("UPDATE settings SET value = ? WHERE key = ?")
          ) {
            await insertUse();
          }
          return result;
        },
      );
      using _batchStub = stub(db, "batch", async (statements, mode) => {
        if (!inserted && JSON.stringify(statements).includes("$.logistics")) {
          await insertUse();
        }
        return originalBatch(statements, mode);
      });
      const { response } = await adminFormPost("/admin/features/logistics", {
        enabled: "false",
      });
      expectFlash(response, IN_USE_HELP, false);
    }
    settings.invalidateCache();
    await settings.loadKeys([
      CONFIG_KEYS.ENABLED_FEATURES,
      CONFIG_KEYS.LISTING_DEFAULTS,
    ]);
    expect(settings.listingDefaults.usesLogistics).toBe(true);
    expect(await storedFeatureEnabled("logistics")).toBe(true);
  });

  it("rolls back Logistics disable when its feature write fails", async () => {
    await setAdminFeatureEnabled("logistics", true);
    await settings.update.listingDefaults({ usesLogistics: true });

    await withFeatureWriteFailure(() =>
      expect(setAdminFeatureEnabled("logistics", false)).rejects.toThrow(
        "feature enable failed",
      ),
    );

    settings.invalidateCache();
    await settings.loadKeys([
      CONFIG_KEYS.ENABLED_FEATURES,
      CONFIG_KEYS.LISTING_DEFAULTS,
    ]);
    expect(settings.features.logistics).toBe(true);
    expect(settings.listingDefaults.usesLogistics).toBe(true);
  });

  it("refuses a crafted send that would disable a feature in use", async () => {
    // The page offers no form at all while a feature is in use, so this send
    // is one no browser could have made. The story owns what that page shows.
    await saveAModifier();
    await setAdminFeatureEnabled("modifiers", true);

    const { response } = await adminFormPost("/admin/features/modifiers", {
      enabled: "false",
    });
    expect(response.status).toBe(302);
    expectFlash(response, IN_USE_HELP, false);
    expect(await storedFeatureEnabled("modifiers")).toBe(true);
  });

  it("keeps a feature enabled when its first record appears during disable", async () => {
    await setAdminFeatureEnabled("modifiers", true);
    const db = getDb();
    const originalExecute = db.execute.bind(db);
    let inserted = false;
    {
      using _executeStub = stub(
        db,
        "execute",
        async (statement: SqlStatement) => {
          const result = await originalExecute(statement);
          const sql = statement.sql;
          if (!inserted && sql.includes("SELECT json_object")) {
            inserted = true;
            await saveAModifier();
          }
          return result;
        },
      );
      const { response } = await adminFormPost("/admin/features/modifiers", {
        enabled: "false",
      });
      expectFlash(response, IN_USE_HELP, false);
    }
    expect(await storedFeatureEnabled("modifiers")).toBe(true);
  });

  it("a feature write works when the stored list lacks a newer feature", async () => {
    const { invoices: _absent, ...saved } = parseEnabledFeatures("");
    await getDb().execute(
      sql`INSERT OR REPLACE INTO settings (key, value) VALUES (${CONFIG_KEYS.ENABLED_FEATURES}, ${JSON.stringify(saved)})`,
    );

    await getDb().execute(
      sql`INSERT INTO listings (created, max_attendees, uses_logistics) VALUES ('2026-11-23', 10, 1)`,
    );

    expect(await storedFeatureEnabled("invoices")).toBe(false);
    expect(await storedFeatureEnabled("logistics")).toBe(true);
  });
});
