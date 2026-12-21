import { assert, assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { PRUNE_SCAN_OPERATIONS_RETENTION_MS } from "#db/processed-scan-operations.ts";
import { runDatabasePruning } from "#db/prune.ts";
import { getAllSessions } from "#db/sessions.ts";
import { getCurrentSettingsVersion, settings } from "#db/settings.ts";
import {
  MAINTENANCE_PRUNE_BATCH,
  PRUNE_CONTACTS_RETENTION_MS,
  PRUNE_LOGINS_RETENTION_MS,
  PRUNE_SESSIONS_RETENTION_MS,
  PRUNE_SUMUP_RETENTION_MS,
  PRUNE_TOKENS_RETENTION_MS,
  PRUNE_UNUSED_STRINGS_RETENTION_MS,
} from "#shared/limits.ts";
import { setSuppressDebugLogs } from "#shared/log-settings.ts";
import { nowMs } from "#shared/now.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createSessionWithoutKey } from "#test-utils/role-sessions.ts";
import {
  attendeeExists,
  contactPreferenceExists,
  insertClaimedPayment,
  insertContactPreference,
  insertLoginAttempt,
  insertOrphanAttendee,
  insertScanOperation,
  insertString,
  insertStrings,
  insertSumupCheckout,
  insertTokenAttempt,
  loginAttemptExists,
  oldOrphanIso,
  paymentExists,
  scanOperationExists,
  stringExists,
  sumupCheckoutExists,
  tokenAttemptExists,
} from "./helpers.ts";

describeWithEnv("db > table pruning", { db: true }, () => {
  it("reports a drained pruning run", async () => {
    expect(await runDatabasePruning()).toEqual({
      checkpoint: null,
      fullBatch: false,
    });
  });

  it("reports a full bounded batch when stale rows remain", async () => {
    const old = new Date(
      nowMs() - PRUNE_UNUSED_STRINGS_RETENTION_MS - 60_000,
    ).toISOString();
    await insertStrings("prune-backlog", old, MAINTENANCE_PRUNE_BATCH + 1);

    const result = await runDatabasePruning();

    expect(result).toEqual({ checkpoint: null, fullBatch: true });
    expect(await stringExists(`prune-backlog-${MAINTENANCE_PRUNE_BATCH}`)).toBe(
      true,
    );
  });

  it("logs the exact total number of deleted rows", async () => {
    setSuppressDebugLogs(false);
    const debugStub = stub(console, "debug");
    try {
      const old = new Date(
        nowMs() - PRUNE_SUMUP_RETENTION_MS - 60_000,
      ).toISOString();
      await insertSumupCheckout("idx_only", old);

      await runDatabasePruning();

      const pruneLogs = debugStub.calls
        .map((call) => String(call.args[0]))
        .filter((line) => line.includes("[Prune]"));
      expect(pruneLogs).toHaveLength(1);
      expect(pruneLogs[0]).toMatch(/\[Prune\] deleted 1 expired rows$/);
    } finally {
      debugStub.restore();
      setSuppressDebugLogs(null);
    }
  });

  describe("pruneSumupCheckouts", () => {
    it("deletes checkout metadata older than retention window", async () => {
      const old = new Date(
        nowMs() - PRUNE_SUMUP_RETENTION_MS - 60_000,
      ).toISOString();
      await insertSumupCheckout("idx_old", old);

      await runDatabasePruning();

      expect(await sumupCheckoutExists("idx_old")).toBe(false);
    });

    it("keeps checkout metadata within retention window", async () => {
      const recent = new Date(nowMs() - 1000).toISOString();
      await insertSumupCheckout("idx_recent", recent);

      await runDatabasePruning();

      expect(await sumupCheckoutExists("idx_recent")).toBe(true);
    });
  });

  describe("pruneUnusedStrings", () => {
    it("deletes unused strings older than retention window", async () => {
      const old = new Date(
        nowMs() - PRUNE_UNUSED_STRINGS_RETENTION_MS - 60_000,
      ).toISOString();
      await insertString("string_old_unused", old, 0);

      await runDatabasePruning();

      expect(await stringExists("string_old_unused")).toBe(false);
    });

    it("keeps unused strings within retention window", async () => {
      const recent = new Date(nowMs() - 1000).toISOString();
      await insertString("string_recent_unused", recent, 0);

      await runDatabasePruning();

      expect(await stringExists("string_recent_unused")).toBe(true);
    });

    it("keeps referenced strings even when older than retention window", async () => {
      const old = new Date(
        nowMs() - PRUNE_UNUSED_STRINGS_RETENTION_MS - 60_000,
      ).toISOString();
      await insertString("string_old_used", old, 1);

      await runDatabasePruning();

      expect(await stringExists("string_old_used")).toBe(true);
    });
  });

  describe("pruneSessions", () => {
    it("deletes sessions whose expiry is past the retention window", async () => {
      const expiredMs = nowMs() - PRUNE_SESSIONS_RETENTION_MS - 60_000;
      await createSessionWithoutKey("stale-tok", "csrf-stale", expiredMs);

      await runDatabasePruning();

      const remaining = await getAllSessions();
      assert(
        !remaining.map((session) => session.csrfToken).includes("csrf-stale"),
      );
    });

    it("keeps active sessions with future expiry", async () => {
      await createSessionWithoutKey(
        "active-tok",
        "csrf-active",
        nowMs() + 60 * 60 * 1000,
      );

      await runDatabasePruning();

      const remaining = await getAllSessions();
      assertArrayIncludes(
        remaining.map((session) => session.csrfToken),
        ["csrf-active"],
      );
    });

    it("keeps recently-expired sessions within retention grace", async () => {
      await createSessionWithoutKey(
        "fresh-expired",
        "csrf-fresh-expired",
        nowMs() - 1_000,
      );

      await runDatabasePruning();

      const remaining = await getAllSessions();
      assertArrayIncludes(
        remaining.map((session) => session.csrfToken),
        ["csrf-fresh-expired"],
      );
    });
  });

  describe("pruneLoginAttempts", () => {
    it("deletes rows with lockouts past retention window", async () => {
      const ipHash = await insertLoginAttempt(
        "1.2.3.4",
        5,
        nowMs() - PRUNE_LOGINS_RETENTION_MS - 60_000,
        nowMs(),
      );

      await runDatabasePruning();

      expect(await loginAttemptExists(ipHash)).toBe(false);
    });

    it("keeps counter-only rows attempted within retention", async () => {
      const ipHash = await insertLoginAttempt("5.6.7.8", 2, null, nowMs());

      await runDatabasePruning();

      expect(await loginAttemptExists(ipHash)).toBe(true);
    });

    it("deletes counter-only rows untouched past retention", async () => {
      const ipHash = await insertLoginAttempt(
        "21.22.23.24",
        2,
        null,
        nowMs() - PRUNE_LOGINS_RETENTION_MS - 60_000,
      );

      await runDatabasePruning();

      expect(await loginAttemptExists(ipHash)).toBe(false);
    });

    it("keeps rows with currently-active lockouts", async () => {
      const ipHash = await insertLoginAttempt(
        "9.10.11.12",
        5,
        nowMs() + 60_000,
        nowMs() - PRUNE_LOGINS_RETENTION_MS - 60_000,
      );

      await runDatabasePruning();

      expect(await loginAttemptExists(ipHash)).toBe(true);
    });
  });

  describe("pruneTokenAttempts", () => {
    it("deletes rows untouched past the retention window", async () => {
      const stale = nowMs() - PRUNE_TOKENS_RETENTION_MS - 60_000;
      const ipHash = await insertTokenAttempt("13.14.15.16", null, stale);

      await runDatabasePruning();

      expect(await tokenAttemptExists(ipHash)).toBe(false);
    });

    it("keeps rows with a recent last_attempt", async () => {
      const ipHash = await insertTokenAttempt("17.18.19.20", null, nowMs());

      await runDatabasePruning();

      expect(await tokenAttemptExists(ipHash)).toBe(true);
    });

    it("deletes stale rows even when a lockout is still active", async () => {
      const stale = nowMs() - PRUNE_TOKENS_RETENTION_MS - 60_000;
      const ipHash = await insertTokenAttempt(
        "21.22.23.24",
        nowMs() + 60_000,
        stale,
      );

      await runDatabasePruning();

      expect(await tokenAttemptExists(ipHash)).toBe(false);
    });
  });

  describe("pruneContacts", () => {
    it("deletes subscribed rows older than the retention window", async () => {
      const stale = nowMs() - PRUNE_CONTACTS_RETENTION_MS - 60_000;
      await insertContactPreference("contact_old", 0, stale);

      await runDatabasePruning();

      expect(await contactPreferenceExists("contact_old")).toBe(false);
    });

    it("keeps subscribed rows within the retention window", async () => {
      await insertContactPreference("contact_recent", 0, nowMs());

      await runDatabasePruning();

      expect(await contactPreferenceExists("contact_recent")).toBe(true);
    });

    it("keeps unsubscribed rows older than the retention window", async () => {
      const stale = nowMs() - PRUNE_CONTACTS_RETENTION_MS - 60_000;
      await insertContactPreference("contact_opt_out", 1, stale);

      await runDatabasePruning();

      expect(await contactPreferenceExists("contact_opt_out")).toBe(true);
    });
  });

  describe("pruneOrphanAttendees", () => {
    const setPolicy = async (age: string, automatic = true) =>
      settings.update.orphanPolicy(
        { original: null, version: await getCurrentSettingsVersion() },
        age,
        automatic,
      );

    it("keeps old orphans while automatic purging is off", async () => {
      await setPolicy("182", false);
      const id = await insertOrphanAttendee(oldOrphanIso());

      await runDatabasePruning();

      expect(await attendeeExists(id)).toBe(true);
    });

    it("deletes orphans older than the configured retention", async () => {
      await setPolicy("182");
      const id = await insertOrphanAttendee(oldOrphanIso());

      await runDatabasePruning();

      expect(await attendeeExists(id)).toBe(false);
    });

    it("keeps orphans newer than the configured retention", async () => {
      await setPolicy("1825");
      const id = await insertOrphanAttendee(oldOrphanIso());

      await runDatabasePruning();

      expect(await attendeeExists(id)).toBe(true);
    });

    it("keeps an orphan whose payment is still being worked on", async () => {
      await setPolicy("182");
      const id = await insertOrphanAttendee(oldOrphanIso());
      await insertClaimedPayment("ps-orphan-held", oldOrphanIso(), id);

      await runDatabasePruning();

      // This purge runs unattended, so an orphan going while a refund is
      // mid-flight destroys the only record that money is moving with nobody
      // watching. The operator's own purge page reads the same rule.
      expect(await attendeeExists(id)).toBe(true);
      expect(await paymentExists("ps-orphan-held")).toBe(true);
    });
  });

  describe("pruneProcessedScanOperations", () => {
    it("deletes rows past the retention window", async () => {
      const stale = new Date(
        nowMs() - PRUNE_SCAN_OPERATIONS_RETENTION_MS - 60_000,
      ).toISOString();
      await insertScanOperation("stale-delivery", stale);

      await runDatabasePruning();

      expect(await scanOperationExists("stale-delivery")).toBe(false);
    });

    it("keeps a delivery whose retry window is still open", async () => {
      await insertScanOperation(
        "fresh-delivery",
        new Date(nowMs()).toISOString(),
      );

      await runDatabasePruning();

      expect(await scanOperationExists("fresh-delivery")).toBe(true);
    });
  });
});
