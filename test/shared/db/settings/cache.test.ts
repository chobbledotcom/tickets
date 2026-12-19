// test-groups: run-alone
// A clock in another suite can extend the primary read window.
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { execute, getDb } from "#db/client.ts";
import { setCacheState } from "#db/settings/cache.ts";
import { writeRawBatch } from "#db/settings/raw-writes.ts";
import {
  bumpSettingsVersion,
  CONFIG_KEYS,
  getCurrentSettingsVersion,
  settings,
} from "#db/settings.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { getAllCacheStats } from "#shared/cache-registry.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { stubResultSet } from "#test-utils/db-helpers/result-set.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { withEnv } from "#test-utils/env.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { enableFeature, settingValue } from "#test-utils/settings.ts";

describeWithEnv("db > settings > cache", { db: true }, () => {
  describe("the cached state itself", () => {
    it("the version stamp reads -1 before any load", () => {
      setCacheState(null);
      expect(settings.version).toBe(-1);
    });

    it("drops only the deleted value from the settings cache", async () => {
      setCacheState(null);
      await settings.setRaw("keep", "saved");
      await settings.update.bookingFee("100");
      await settings.update.bookingFee("");
      expect(settings.getCachedRaw(CONFIG_KEYS.BOOKING_FEE)).toBeNull();
      expect(settings.getCachedRaw("keep")).toBe("saved");
      expect(
        getAllCacheStats().find((s) => s.name === "settings")?.entries,
      ).toBe(1);
    });

    it("a stored empty string reads back as an empty string", async () => {
      await settings.setRaw("memo_empty", "");
      await settings.loadKeys(["memo_empty"]);
      expect(settings.getCachedRaw("memo_empty")).toBe("");
    });

    it("getSetting returns null for missing key", () => {
      const value = settings.getCachedRaw("missing");
      expect(value).toBeNull();
    });

    it("setSetting and getSetting work together", async () => {
      await settings.setRaw("test_key", "test_value");
      await settings.loadKeys(["test_key"]);
      const value = settings.getCachedRaw("test_key");
      expect(value).toBe("test_value");
    });

    it("setSetting overwrites existing value", async () => {
      await settings.setRaw("key", "value1");
      await settings.setRaw("key", "value2");
      await settings.loadKeys(["key"]);
      const value = settings.getCachedRaw("key");
      expect(value).toBe("value2");
    });
  });

  describe("the shared version stamp", () => {
    it("writes several raw settings with one shared version bump", async () => {
      const before = await getCurrentSettingsVersion();

      await writeRawBatch([
        ["batch_one", "first"],
        ["batch_two", "second"],
      ]);

      expect(settings.getCachedRaw("batch_one")).toBe("first");
      expect(settings.getCachedRaw("batch_two")).toBe("second");
      expect(await getCurrentSettingsVersion()).toBe(before + 1);
    });

    /** Both cases change the stored provider and reload it; they differ only
     *  in the path the change takes, and so in whether this process's cache
     *  hears about it. */
    const writes: readonly {
      readonly name: string;
      readonly dropsCacheFirst: boolean;
      readonly write: (statement: SqlStatement) => Promise<unknown>;
      readonly served: string;
    }[] = [
      {
        dropsCacheFirst: true,
        name: "settings table writes invalidate the loaded settings cache",
        served: "square",
        write: execute,
      },
      {
        dropsCacheFirst: false,
        name: "a raw DB change with no version bump is not picked up (cache stays authoritative)",
        served: "stripe",
        write: (statement) => getDb().execute(statement),
      },
    ];

    for (const { dropsCacheFirst, name, served, write } of writes) {
      it(name, async () => {
        await settings.update.paymentProvider("stripe");
        if (dropsCacheFirst) settings.invalidateCache();
        await settings.loadKeys([CONFIG_KEYS.PAYMENT_PROVIDER]);
        expect(settings.paymentProvider).toBe("stripe");

        await write(
          sql`UPDATE settings SET value = ${"square"} WHERE key = ${CONFIG_KEYS.PAYMENT_PROVIDER}`,
        );
        await settings.loadKeys([CONFIG_KEYS.PAYMENT_PROVIDER]);

        // A write through the client drops this cache. A raw write leaves the
        // loaded value in place, because no version moved under it.
        expect(settings.paymentProvider).toBe(served);
      });
    }

    it("a change that bumps the settings version is picked up on the next load", async () => {
      // This process caches the current (unset) provider at the current version.
      await settings.loadKeys([CONFIG_KEYS.PAYMENT_PROVIDER]);
      expect(settings.paymentProvider).toBeNull();

      // Simulate another isolate switching to Stripe: it changes the value in
      // the DB and bumps the shared settings version, exactly as its write
      // would leave the database.
      await getDb().execute(
        sql`INSERT OR REPLACE INTO settings (key, value) VALUES (${CONFIG_KEYS.PAYMENT_PROVIDER}, ${"stripe"})`,
      );
      await bumpSettingsVersion();

      // The bumped version invalidates this process's cache on the next load.
      await settings.loadKeys([CONFIG_KEYS.PAYMENT_PROVIDER]);
      expect(settings.paymentProvider).toBe("stripe");
    });

    it("a settings write through the client refreshes this request's version memo", async () => {
      await withRequestContext(async () => {
        await settings.setRaw("memo_version", "one");
        await settings.loadKeys(["memo_version"]);
        expect(settings.getCachedRaw("memo_version")).toBe("one");
        const stamped = settings.version;

        // Another isolate bumps the version without telling this request...
        await getDb().execute(
          sql`INSERT OR REPLACE INTO settings (key, value) VALUES (${"memo_version"}, ${"two"})`,
        );
        await bumpSettingsVersion();

        // ...then a settings write through the client invalidates this
        // request's caches, the version memo included.
        await execute(
          sql`INSERT OR REPLACE INTO settings (key, value) VALUES (${"memo_version"}, ${"two"})`,
        );

        // The dropped memo re-probes, so the reload stamps the version that
        // moved while this request was holding an older one.
        await settings.loadKeys(["memo_version"]);
        expect(settings.version).toBe(stamped + 1);
        expect(settings.getCachedRaw("memo_version")).toBe("two");
      });
    });
  });

  describe("settings version probe", () => {
    it("treats a missing settings_version row as version 0", async () => {
      await getDb().execute(
        sql`DELETE FROM settings WHERE key = ${CONFIG_KEYS.SETTINGS_VERSION}`,
      );
      expect(await getCurrentSettingsVersion()).toBe(0);
      await bumpSettingsVersion();
      expect(await settingValue(CONFIG_KEYS.SETTINGS_VERSION)).toBe("1");
    });

    it("reads multi-digit versions in decimal", async () => {
      await getDb().execute(
        sql`UPDATE settings SET value = ${"19"} WHERE key = ${CONFIG_KEYS.SETTINGS_VERSION}`,
      );
      expect(await getCurrentSettingsVersion()).toBe(19);
    });

    it("does not bump the version for a repeated feature choice", async () => {
      await enableFeature("money");
      const version = await getCurrentSettingsVersion();
      await enableFeature("money");
      expect(await getCurrentSettingsVersion()).toBe(version);
    });

    const expectPrimaryVersionAfter = async (
      write: (before: number) => Promise<void>,
    ): Promise<void> => {
      using clock = new FakeTime();
      clock.tick(60_000);
      const before = await getCurrentSettingsVersion();
      await write(before);
      using _remote = withEnv({ DB_URL: "libsql://replica.test" });
      using _lag = aroundDbRead(
        (query) => query.startsWith("SELECT value FROM settings"),
        () => Promise.resolve(stubResultSet([{ value: String(before) }])),
      );
      expect(await getCurrentSettingsVersion()).toBe(before + 1);
    };

    it("reads the new version from the primary after a local write", async () => {
      await expectPrimaryVersionAfter(async (before) => {
        await execute(
          sql`UPDATE settings SET value = ${String(before + 1)} WHERE key = ${CONFIG_KEYS.SETTINGS_VERSION}`,
        );
      });
    });

    it("reads the new version from the primary after updateListingDefaults", async () => {
      await expectPrimaryVersionAfter(async (before) => {
        expect(
          await settings.update.listingDefaults({ hidden: true }, before),
        ).toBe(true);
      });
    });

    it("reads the new version from the primary after a feature trigger bumps settings", async () => {
      await expectPrimaryVersionAfter(async () => {
        await execute(
          sql`INSERT INTO categories (slug, slug_index, name) VALUES (${"trigger-cat"}, ${"trigger-cat-idx"}, ${"Trigger Cat"})`,
        );
      });
    });

    it("increments the version on each settings write", async () => {
      const before = await getCurrentSettingsVersion();
      await settings.update.theme("dark");
      expect(await getCurrentSettingsVersion()).toBe(before + 1);
    });
  });
});
