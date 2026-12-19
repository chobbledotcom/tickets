import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { encrypt } from "#crypto/encryption.ts";
import { executeWithoutCacheInvalidation } from "#db/client.ts";
import { ALL_SETTINGS_KEYS, CONFIG_KEYS, settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("business-email", { db: true }, () => {
  it("returns empty string when no business email is set", () => {
    expect(settings.businessEmail).toBe("");
  });

  describe("settings cache integration", () => {
    it("uses settings cache for reads", async () => {
      await settings.update.businessEmail("cached@example.com");
      await settings.loadKeys([CONFIG_KEYS.BUSINESS_EMAIL]);
      await executeWithoutCacheInvalidation(
        sql`UPDATE settings SET value = ${await encrypt(
          "changed@example.com",
        )} WHERE key = ${CONFIG_KEYS.BUSINESS_EMAIL}`,
      );
      await settings.loadKeys([CONFIG_KEYS.BUSINESS_EMAIL]);

      expect(settings.businessEmail).toBe("cached@example.com");
    });

    it("invalidateSettingsCache forces decrypt from database", async () => {
      await settings.update.businessEmail("encrypted@example.com");
      await executeWithoutCacheInvalidation(
        sql`UPDATE settings SET value = ${await encrypt(
          "refreshed@example.com",
        )} WHERE key = ${CONFIG_KEYS.BUSINESS_EMAIL}`,
      );
      settings.invalidateCache();
      await settings.loadKeys(ALL_SETTINGS_KEYS);

      expect(settings.businessEmail).toBe("refreshed@example.com");
    });
  });
});
