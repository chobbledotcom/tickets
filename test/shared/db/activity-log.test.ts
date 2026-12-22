import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { decrypt, ENCRYPTION_PREFIX, encrypt } from "#crypto/encryption.ts";
import { HYBRID_PREFIX } from "#crypto/hybrid.ts";

import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import {
  getAttendeeActivityLog,
  getListingActivityLog,
  globalActivityReads,
  logActivities,
  logActivity,
} from "#db/activity-log.ts";
import { execute, queryOne } from "#db/client.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { nowIso } from "#shared/now.ts";
import {
  getAllActivityLog,
  insertLegacyActivity,
} from "#test-utils/activity-log.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { withTestSession } from "#test-utils/session.ts";
import { countDatabaseCalls } from "#test-utils/subrequest-budget.ts";

/** Raw (still-encrypted) stored message for the latest activity-log row. */
const latestRawMessage = async (): Promise<string> =>
  (await queryOne<{ message: string }>(
    sql`SELECT message FROM activity_log ORDER BY id DESC LIMIT 1`,
  ))!.message;

describeWithEnv("db > activity log", { db: true }, () => {
  it("writes nothing, and asks the database for nothing, for an empty list", async () => {
    const logged: unknown[] = [];

    const calls = await countDatabaseCalls(0, async () => {
      logged.push(...(await logActivities([])));
    });

    expect(calls).toBe(0);
    expect(logged).toEqual([]);
  });

  it("logActivity creates log entry with message", async () => {
    const entry = await logActivity("Test action");

    expect(entry.message).toBe("Test action");
    expect(entry.listingId).toBeNull();
    expect(entry.created).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
    );
  });

  it("logActivity creates log entry with listing ID", async () => {
    const listing = await createTestListing({
      maxAttendees: 50,
      thankYouUrl: "https://example.com",
    });
    const entry = await logActivity(
      "Created listing 'Test Listing'",
      listing.id,
    );

    expect(entry.listingId).toBe(listing.id);
    expect(entry.message).toBe("Created listing 'Test Listing'");
  });

  it("stores messages encrypted with the owner key, not DB_ENCRYPTION_KEY", async () => {
    await logActivity("Sensitive note");
    const stored = await latestRawMessage();

    // Owner-key (hybrid RSA+AES) format, not the env-key (enc:) format.
    expect(stored.startsWith(HYBRID_PREFIX)).toBe(true);
    expect(stored.startsWith(ENCRYPTION_PREFIX)).toBe(false);
    // A database dump plus DB_ENCRYPTION_KEY cannot read it: the env-key
    // decrypt rejects an owner-key payload outright.
    // Deliberately decrypt the owner-key payload with the env-key scheme —
    // wrong-scheme fixture cast; the runtime rejection is the assertion.
    await expect(decrypt(stored as EnvKeyEncrypted)).rejects.toThrow();
  });

  it("reading owner-key entries fails closed without a session", async () => {
    await logActivity("Owner-key entry");

    await expect(
      readTestPart(globalActivityReads(100).activity),
    ).rejects.toThrow("Private key unavailable for session");
  });

  it("loads the public key on demand when the snapshot was reset", async () => {
    // A mid-request cache reset (setup, restore, database reset) blanks the
    // snapshot while the key is still in the DB; logActivity must reload it
    // rather than fall back to the env key.
    settings.invalidateCache();
    await logActivity("after a cache reset");

    // Stored owner-key (hybrid), not env-key — the reload found the DB key.
    expect((await latestRawMessage()).startsWith(HYBRID_PREFIX)).toBe(true);
  });

  it("uses the stored public key when the snapshot stays empty after reload", async () => {
    settings.invalidateCache();
    // A concurrent reset leaves the key absent on both snapshot reads.
    settings.setForTest({ public_key: "" });

    await logActivity("during a concurrent cache reset");

    expect((await latestRawMessage()).startsWith(HYBRID_PREFIX)).toBe(true);
  });

  it("reads legacy env-key rows without a session", async () => {
    // A row written before the owner-key switch (env-key format). Such rows
    // decrypt with the env key, so they still render with no session in scope.
    await execute(
      sql`INSERT INTO activity_log (message, created, listing_id, attendee_id) VALUES (${await encrypt("legacy entry")}, ${nowIso()}, NULL, NULL)`,
    );

    const { entries } = await readTestPart(globalActivityReads(100).activity);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.message).toBe("legacy entry");
  });

  it("does not open an owner-only message beyond the visible page", async () => {
    await logActivity("Older private entry");
    await insertLegacyActivity("Latest entry");
    const { entries, hasNext } = await readTestPart(
      globalActivityReads(1).activity,
    );
    expect(entries.map((entry) => entry.message)).toEqual(["Latest entry"]);
    expect(hasNext).toBe(true);
  });

  it("logActivity records attendee id 0 and getAttendeeActivityLog filters by it", async () => {
    await logActivity("Unrelated entry");
    await logActivity("Balance paid", null, 0);
    await logActivity("Other attendee", null, 99);

    const entries = await withTestSession(() => getAttendeeActivityLog(0));
    expect(entries).toHaveLength(1);
    expect(entries[0]!.message).toBe("Balance paid");
    expect(entries[0]!.attendeeId).toBe(0);
  });

  it("getListingActivityLog returns entries for specific listing", async () => {
    const listing1 = await createTestListing({
      maxAttendees: 50,
      name: "Listing One",
      thankYouUrl: "https://example.com",
    });
    const listing2 = await createTestListing({
      maxAttendees: 50,
      name: "Listing Two",
      thankYouUrl: "https://example.com",
    });

    await logActivity("Action for listing 1", listing1.id);
    await logActivity("Another action for listing 1", listing1.id);
    await logActivity("Action for listing 2", listing2.id);

    const listing1Log = await withTestSession(() =>
      getListingActivityLog(listing1.id),
    );
    // REST API also logs listing creation, so we have 3 entries for listing 1
    expect(listing1Log.length).toBe(3);
    expect(listing1Log[0]?.message).toBe("Another action for listing 1");
    expect(listing1Log[1]?.message).toBe("Action for listing 1");
  });

  it("getListingActivityLog returns empty array when no entries", async () => {
    const entries = await getListingActivityLog(999);
    expect(entries).toEqual([]);
  });

  // Listing 0 is still a listing filter, not "no filter" — asking for a listing
  // that cannot exist must return nothing rather than every listing's entries.
  it("getListingActivityLog for listing 0 returns no entries", async () => {
    const listing = await createTestListing({
      maxAttendees: 50,
      name: "Has entries",
      thankYouUrl: "https://example.com",
    });
    await logActivity("Action for a real listing", listing.id);

    const entries = await withTestSession(() => getListingActivityLog(0));

    expect(entries).toEqual([]);
  });

  it("getListingActivityLog respects limit", async () => {
    const listing = await createTestListing({
      maxAttendees: 50,
      thankYouUrl: "https://example.com",
    });

    await logActivity("Action 1", listing.id);
    await logActivity("Action 2", listing.id);
    await logActivity("Action 3", listing.id);

    const entries = await withTestSession(() =>
      getListingActivityLog(listing.id, 2),
    );
    expect(entries.length).toBe(2);
  });

  it("getAllActivityLog returns all entries", async () => {
    const listing = await createTestListing({
      maxAttendees: 50,
      name: "Test Listing",
      thankYouUrl: "https://example.com",
    });

    await logActivity("Global action");
    await logActivity("Listing action", listing.id);

    const entries = await getAllActivityLog();
    // REST API logs listing creation, so we have 3 entries total
    expect(entries.length).toBe(3);
  });

  it("getAllActivityLog returns entries in descending order", async () => {
    await logActivity("First action");
    await logActivity("Second action");
    await logActivity("Third action");

    const entries = await getAllActivityLog();
    expect(entries[0]?.message).toBe("Third action");
    expect(entries[1]?.message).toBe("Second action");
    expect(entries[2]?.message).toBe("First action");
  });

  it("getAllActivityLog respects limit", async () => {
    await logActivity("Action 1");
    await logActivity("Action 2");
    await logActivity("Action 3");

    const entries = await getAllActivityLog(2);
    expect(entries.map((entry) => entry.message)).toEqual([
      "Action 3",
      "Action 2",
    ]);
  });
});
