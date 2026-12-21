// test-groups: run-alone
// A clock in another suite can extend the primary read window.
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { FakeTime } from "@std/testing/time";
import { execute, getDb } from "#db/client.ts";
import { runWithPublicPageReads } from "#db/public-page-reads.ts";
import { writeRawBatch } from "#db/settings/raw-writes.ts";
import {
  bumpSettingsVersion,
  CONFIG_KEYS,
  getCurrentSettingsVersion,
  settings,
} from "#db/settings.ts";
import { type SqlStatement, sql, sqlList } from "#db/sql.ts";
import { getAllCacheStats } from "#shared/cache-registry.ts";
import { proxyMembers } from "#shared/proxy-members.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { stubResultSet } from "#test-utils/db-helpers/result-set.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { withEnv } from "#test-utils/env.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import {
  connectEmailProvider,
  enableFeature,
  settingValue,
} from "#test-utils/settings.ts";

describeWithEnv("db > settings > cache", { db: true }, () => {
  describe("the cached state itself", () => {
    it("the version stamp reads -1 before any load", () => {
      settings.invalidateCache();
      expect(settings.version).toBe(-1);
    });

    it("drops only the deleted value from the settings cache", async () => {
      settings.invalidateCache();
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

  const policy = [
    CONFIG_KEYS.AUTO_PURGE_ORPHANS,
    CONFIG_KEYS.ORPHAN_PURGE_RETENTION,
  ];

  const currentPolicy = () => ({
    automatic: settings.autoPurgeOrphans,
    retention: settings.orphanPurgeRetention,
    stored: settings.getCachedRaw(CONFIG_KEYS.AUTO_PURGE_ORPHANS),
    version: settings.version,
  });

  const savePolicy = (version: number | null, automatic: boolean) =>
    settings.update.orphanPolicy(
      { original: null, version },
      automatic ? "365" : "730",
      automatic,
    );

  const disabledPolicy = (version: number) => ({
    automatic: false,
    retention: "730",
    stored: "false",
    version,
  });

  const disableOnPeer = (version: number) =>
    getDb().batch([
      sql`UPDATE settings SET value = ${"false"} WHERE key = ${CONFIG_KEYS.AUTO_PURGE_ORPHANS}`,
      sql`UPDATE settings SET value = ${"730"} WHERE key = ${CONFIG_KEYS.ORPHAN_PURGE_RETENTION}`,
      sql`UPDATE settings SET value = ${String(version)} WHERE key = ${CONFIG_KEYS.SETTINGS_VERSION}`,
    ]);

  it("keeps each request's policy and revision together across awaits", async () => {
    await withRequestContext(async () => {
      await settings.loadKeys(policy);
      const original = currentPolicy();
      await withRequestContext(async () => {
        await savePolicy(original.version, false);
        await settings.loadKeys(policy);
        expect(currentPolicy()).toEqual(disabledPolicy(original.version + 1));
      });
      expect(currentPolicy()).toEqual(original);
    });
  });

  it("keeps public reads separate from the request that runs maintenance", async () => {
    const version = await getCurrentSettingsVersion();
    await savePolicy(version, true);
    await withRequestContext(async () => {
      await settings.loadKeys(policy);
      const original = currentPolicy();
      await disableOnPeer(version + 2);
      await runWithPublicPageReads(async () => {
        await settings.loadKeys(policy);
        expect(settings.autoPurgeOrphans).toBe(false);
        expect(settings.version).toBe(version + 2);
      });
      expect(currentPolicy()).toEqual(original);
    });
  });

  it("keeps the newer policy when an earlier commit returns late", async () => {
    const version = await getCurrentSettingsVersion();
    const db = getDb();
    const begin = db.transaction.bind(db);
    using _delay = stub(db, "transaction", async (mode) => {
      const tx = await begin(mode);
      return proxyMembers(tx, {
        commit: async () => {
          await tx.commit();
          await disableOnPeer(version + 2);
          await withRequestContext(() => settings.loadKeys(policy));
        },
      });
    });
    await withRequestContext(async () => {
      await settings.loadKeys(policy);
      expect(await savePolicy(version, true)).toBe(true);
      expect(currentPolicy()).toEqual(disabledPolicy(version + 2));
    });
    expect(currentPolicy()).toEqual(disabledPolicy(version + 2));
  });

  it("does not let a delayed policy load re-enable automatic deletion", async () => {
    const version = await getCurrentSettingsVersion();
    await savePolicy(version, true);
    settings.invalidateCache();
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const delayed = withRequestContext(async () => {
      using _pause = aroundDbRead(
        (query) => query.startsWith("SELECT key, value FROM settings"),
        async (read) => {
          const rows = await read();
          started.resolve();
          await resume.promise;
          return rows;
        },
      );
      await settings.loadKeys(policy);
      return currentPolicy();
    });
    try {
      await Promise.race([started.promise, delayed]);
      await savePolicy(version + 1, false);
    } finally {
      resume.resolve();
    }
    const saved = disabledPolicy(version + 2);
    expect(await delayed).toEqual(saved);
    await withRequestContext(() => settings.loadKeys(policy));
    expect(currentPolicy()).toEqual(saved);
  });

  it("reloads the whole requested group if a missing key has a newer revision", async () => {
    const version = await getCurrentSettingsVersion();
    await savePolicy(version, true);
    settings.invalidateCache();
    await withRequestContext(async () => {
      await settings.loadKeys([CONFIG_KEYS.AUTO_PURGE_ORPHANS]);
      await disableOnPeer(version + 2);
      await settings.loadKeys(policy);
      expect(currentPolicy()).toEqual(disabledPolicy(version + 2));
    });
  });

  it("uses a complete newer policy when a peer saves after the probe", async () => {
    const version = await getCurrentSettingsVersion();
    await savePolicy(version, true);
    settings.invalidateCache();
    await settings.loadKeys([CONFIG_KEYS.THEME]);
    using _race = aroundDbRead(
      (query) => query.startsWith("SELECT value FROM settings"),
      async (read) => {
        const previous = await read();
        await disableOnPeer(version + 2);
        return previous;
      },
    );
    await withRequestContext(() => settings.loadKeys(policy));
    expect(currentPolicy()).toEqual(disabledPolicy(version + 2));
  });

  it("rejects a complete replica policy older than the cached revision", async () => {
    using clock = new FakeTime();
    const version = await getCurrentSettingsVersion();
    await savePolicy(version, true);
    const keys = sqlList([CONFIG_KEYS.SETTINGS_VERSION, ...policy]);
    const replica = await getDb().execute(
      sql`SELECT key, value FROM settings WHERE key IN (${keys})`,
    );
    await disableOnPeer(version + 2);
    settings.invalidateCache();
    await settings.loadKeys([CONFIG_KEYS.THEME]);
    clock.tick(60_000);
    using _remote = withEnv({ DB_URL: "libsql://replica.test" });
    using _lag = aroundDbRead(
      (query) => query.startsWith("SELECT key, value FROM settings"),
      () => Promise.resolve(replica),
    );
    await withRequestContext(() => settings.loadKeys(policy));
    expect(currentPolicy()).toEqual(disabledPolicy(version + 2));
  });

  it("does not carry unrelated values across a missed revision", async () => {
    await settings.update.theme("dark");
    await settings.loadKeys([CONFIG_KEYS.THEME]);
    await getDb().execute(
      sql`UPDATE settings SET value = ${"light"} WHERE key = ${CONFIG_KEYS.THEME}`,
    );
    await bumpSettingsVersion();
    const version = await getCurrentSettingsVersion();
    await savePolicy(version, false);
    expect(settings.getCachedRaw(CONFIG_KEYS.THEME)).toBeNull();
    await settings.loadKeys([CONFIG_KEYS.THEME]);
    expect(settings.theme).toBe("light");
  });

  it("loads the saved policy and revision on redirect while the replica lags", async () => {
    using clock = new FakeTime();
    clock.tick(60_000);
    const version = await getCurrentSettingsVersion();
    await withRequestContext(async () => {
      await settings.loadKeys(policy);
      await savePolicy(version, false);
      expect(settings.version).toBe(version + 1);
    });
    using _remote = withEnv({ DB_URL: "libsql://replica.test" });
    using _lag = aroundDbRead(
      (query) => query.includes("FROM settings"),
      () => Promise.resolve(stubResultSet([{ value: String(version) }])),
    );
    settings.invalidateCache();
    expect(await getCurrentSettingsVersion()).toBe(version + 1);
    await withRequestContext(async () => {
      await settings.loadKeys(policy);
      expect(currentPolicy()).toEqual(disabledPolicy(version + 1));
    });
  });

  it("retains an omitted sender but clears an explicitly blank address", async () => {
    await connectEmailProvider("resend", "saved-key", "old@example.com");
    const save = async (fromAddress: string | undefined) => {
      const version = await getCurrentSettingsVersion();
      const result = await settings.update.email.connection(
        { original: null, version },
        { apiKey: "", fromAddress, provider: "resend" },
      );
      expect(result).toBe("saved");
      settings.invalidateCache();
      await settings.loadKeys([
        CONFIG_KEYS.EMAIL_FROM_ADDRESS,
        CONFIG_KEYS.EMAIL_API_KEY,
      ]);
      expect(settings.email.apiKey).toBe("saved-key");
      return settings.email.fromAddress;
    };
    expect(await save(undefined)).toBe("old@example.com");
    expect(await save("")).toBe("");
  });

  describe("settings version probe", () => {
    it("requires an explicit revision even before the first settings write", async () => {
      await getDb().execute(
        sql`DELETE FROM settings WHERE key = ${CONFIG_KEYS.SETTINGS_VERSION}`,
      );
      settings.invalidateCache();
      expect(await getCurrentSettingsVersion()).toBe(0);
      expect(await savePolicy(null, true)).toBe(false);
      expect(await getCurrentSettingsVersion()).toBe(0);
      expect(await savePolicy(0, false)).toBe(true);
      expect(await settingValue(CONFIG_KEYS.SETTINGS_VERSION)).toBe("1");
      settings.invalidateCache();
      await settings.loadKeys(policy);
      expect(currentPolicy()).toEqual(disabledPolicy(1));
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

    it("reads the new version from the primary after a local write", async () => {
      using clock = new FakeTime();
      clock.tick(60_000);
      const before = await getCurrentSettingsVersion();
      await execute(
        sql`UPDATE settings SET value = ${String(before + 1)} WHERE key = ${CONFIG_KEYS.SETTINGS_VERSION}`,
      );
      using _remote = withEnv({ DB_URL: "libsql://replica.test" });
      using _lag = aroundDbRead(
        (query) => query.startsWith("SELECT value FROM settings"),
        () => Promise.resolve(stubResultSet([{ value: String(before) }])),
      );
      expect(await getCurrentSettingsVersion()).toBe(before + 1);
    });

    it("increments the version on each settings write", async () => {
      const before = await getCurrentSettingsVersion();
      await settings.update.theme("dark");
      expect(await getCurrentSettingsVersion()).toBe(before + 1);
    });
  });
});
