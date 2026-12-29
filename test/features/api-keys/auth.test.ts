import { expect } from "@std/expect";
import { describe, test } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { encrypt } from "#crypto/encryption.ts";
import { hmacHash } from "#crypto/hashing.ts";
import type { WrappedKey } from "#crypto/sealed.ts";
import { generateSecureToken } from "#crypto/utils.ts";
import { getDb } from "#db/client.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { insertInto } from "#db/write.ts";
import { apiKeyLimiter } from "#features/api-keys/attempts.ts";
import { handleRequest } from "#routes";
import { APIKEY_LOCKOUT_MS, MAX_APIKEY_ATTEMPTS } from "#shared/limits.ts";
import { assertJson, expectStatus } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { mockRequest } from "#test-utils/request.ts";
import { createKeyedRoleSession } from "#test-utils/role-sessions.ts";
import {
  createTestApiKeyFull,
  requestAsApiKey,
  requestAsSession,
  testCookie,
  testCsrfToken,
} from "#test-utils/session.ts";

/** The listings payload is a list, whatever it holds. */
const expectListingsArray = (body: { listings: unknown }): void => {
  expect(Array.isArray(body.listings)).toBe(true);
};

describeWithEnv("API key authentication", { db: true }, () => {
  describe("Bearer token authentication", () => {
    test("authenticates /api/admin/* request with Bearer token", async () => {
      await createTestListing({ name: "Bearer Test" });

      const { apiKey } = await createTestApiKeyFull("Auth Test");

      await assertJson(
        handleRequest(requestAsApiKey("/api/admin/listings", apiKey)),
        200,
        expectListingsArray,
      );
    });

    test("concurrent keys retain their own access after a role downgrade", async () => {
      const listing = await createTestListing();
      const path = `/api/admin/listings/${listing.id}/attendees`;
      const { userId } = await createKeyedRoleSession("manager", {
        csrfToken: "staff-csrf",
        token: "staff-session",
        username: "staff",
      });
      const owner = await createTestApiKeyFull("Owner");
      const staff = await createTestApiKeyFull("Staff", userId);
      const roster = (key: string) => handleRequest(requestAsApiKey(path, key));
      expectStatus(200)(await roster(staff.apiKey));
      await getDb().execute(
        sql`UPDATE users SET admin_level = ${await encrypt("agent")} WHERE id = ${userId}`,
      );

      const [allowed, forbidden] = await Promise.all([
        roster(owner.apiKey),
        roster(staff.apiKey),
      ]);
      expect(allowed.status).toBe(200);
      expect(forbidden.status).toBe(403);
    });

    test("an invalid bearer is refused even with a valid cookie", async () => {
      const request = requestAsApiKey("/api/admin/listings", "bad-key", {
        headers: { cookie: await testCookie() },
      });
      await assertJson(handleRequest(request), 401, (body) => {
        expect(body).toEqual({ error: "Invalid API key" });
      });
    });

    test("a cookie cannot write through the mount without CSRF", async () => {
      const request = mockRequest("/api/admin/listings", {
        body: JSON.stringify({ max_attendees: 10, name: "Not created" }),
        headers: {
          "content-type": "application/json",
          cookie: await testCookie(),
        },
        method: "POST",
      });
      await assertJson(handleRequest(request), 403, (body) => {
        expect(body).toEqual({ error: "Forbidden" });
      });
    });

    for (const [name, request, status] of [
      [
        "rejects invalid Bearer token",
        requestAsApiKey("/api/admin/listings", "invalid-token"),
        401,
      ],
      [
        "rejects request without auth",
        mockRequest("/admin/api-keys/docs"),
        302,
      ],
    ] as const) {
      test(name, async () => {
        expectStatus(status)(await handleRequest(request));
      });
    }

    test("locks out Bearer auth after too many failed attempts and allows it after expiry", async () => {
      using time = new FakeTime(1_800_000_000_000);
      const { apiKey } = await createTestApiKeyFull("Rate Limited");
      // Saturate the failed-attempt limit for the test's "direct" IP. Once
      // locked, even a valid key is rejected until the lockout expires.
      // single-assignment-ignore: The test walks the retry attempts once.
      for (let i = 0; i < MAX_APIKEY_ATTEMPTS; i++) {
        await apiKeyLimiter.record("direct");
      }

      expectStatus(401)(
        await handleRequest(requestAsApiKey("/api/admin/listings", apiKey)),
      );

      time.tick(APIKEY_LOCKOUT_MS + 1);
      expectStatus(200)(
        await handleRequest(requestAsApiKey("/api/admin/listings", apiKey)),
      );
    });
  });

  describe("admin JSON API", () => {
    test("GET /api/admin/listings returns listings via API key", async () => {
      await createTestListing({ name: "Test Listing" });

      const { apiKey } = await createTestApiKeyFull("Listings API");

      const body = await assertJson(
        handleRequest(requestAsApiKey("/api/admin/listings", apiKey)),
        200,
        (body) => {
          expect(body.listings.length).toBeGreaterThan(0);
          expect(body.admin_level).toBe("owner");
          expect(body.currency).toBe("GBP");
        },
      );

      // Verify snake_case keys and no internal fields
      const listing = body.listings[0];
      expect(listing.name).toBe("Test Listing");
      expect(typeof listing.max_attendees).toBe("number");
      expect(listing.attendee_count).toBe(0);
      expect(typeof listing.listing_type).toBe("string");
      expect(Object.hasOwn(listing, "slug_index")).toBe(false);
    });

    test("GET /api/admin/listings returns listings via cookie+CSRF", async () => {
      await createTestListing({ name: "Cookie Listing" });

      const cookie = await testCookie();
      const csrfToken = await testCsrfToken();

      await assertJson(
        handleRequest(
          requestAsSession("/api/admin/listings", { cookie, csrfToken }),
        ),
        200,
        expectListingsArray,
      );
    });

    for (const [name, request] of [
      [
        "GET /api/admin/listings returns 401 for invalid API key",
        requestAsApiKey("/api/admin/listings", "bad-key"),
      ],
      [
        "GET /api/admin/listings returns 401 without auth",
        mockRequest("/api/admin/listings"),
      ],
    ] as const) {
      test(name, async () => {
        expectStatus(401)(await handleRequest(request));
      });
    }

    test("returns 401 when API key user no longer exists", async () => {
      const token = generateSecureToken();
      const keyIndex = await hmacHash(token);

      // Disable FK checks to insert an orphaned API key row
      await getDb().execute(sql`PRAGMA foreign_keys = OFF`);
      await getDb().execute(
        insertInto(tables.api_keys, {
          created: new Date().toISOString(),
          keyIndex,
          lastUsed: "",
          name: await encrypt("Ghost"),
          userId: 9999,
          wrappedDataKey: "dummy" as WrappedKey,
        }),
      );
      await getDb().execute(sql`PRAGMA foreign_keys = ON`);

      expectStatus(401)(
        await handleRequest(requestAsApiKey("/api/admin/listings", token)),
      );
    });

    test("returns 401 when API key wrapped data key is corrupted", async () => {
      const { apiKey, id } = await createTestApiKeyFull("Corrupt Key");

      // Corrupt the wrapped_data_key in the DB
      await getDb().execute(
        sql`UPDATE api_keys SET wrapped_data_key = ${"corrupted-data"} WHERE id = ${id}`,
      );

      expectStatus(401)(
        await handleRequest(requestAsApiKey("/api/admin/listings", apiKey)),
      );
    });

    test("GET /api/admin/listings serves a cookie without a CSRF header", async () => {
      await createTestListing({ name: "CSRF Listing" });
      const cookie = await testCookie();

      // A safe GET carries no body and can't mutate state, so a cookie session
      // need not (and a feed/browser client often cannot) send an x-csrf-token
      // header to read a JSON endpoint.
      await assertJson(
        handleRequest(
          mockRequest("/api/admin/listings", {
            headers: { cookie },
          }),
        ),
        200,
        expectListingsArray,
      );
    });

    test("request succeeds when touchApiKeyLastUsed fails (fire-and-forget)", async () => {
      await createTestListing({ name: "Touch Test" });
      const { apiKey } = await createTestApiKeyFull("Touch Test Key");

      // Make touchApiKeyLastUsed throw via test hook
      const { setTouchOverride } = await import("#shared/test-overrides.ts");
      setTouchOverride(new Error("touch failed"));

      try {
        // The request succeeds despite touchApiKeyLastUsed throwing.
        expectStatus(200)(
          await handleRequest(requestAsApiKey("/api/admin/listings", apiKey)),
        );
      } finally {
        setTouchOverride(null);
      }
    });
  });
});
