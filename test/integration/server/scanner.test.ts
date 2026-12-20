/**
 * Tests for the QR scanner admin feature
 * GET /admin/listing/:id/scanner - Scanner page
 * POST /admin/listing/:id/scan - JSON check-in API
 *
 * Sits beside the story `@story:attendees.checking-people-in-at-the-door`:
 * these own the branch cover, and the requests only a crafted POST can make.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { sql } from "#db/sql.ts";
import { handleRequest } from "#routes";
import { verifySignedCsrfToken } from "#shared/csrf.ts";
import { SCANNER_CSRF_MAX_AGE_S } from "#shared/limits.ts";
import { assertJson, expectApiError } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { orphanAttendeeBooking } from "#test-utils/db-fault.ts";
import { createTestAttendeeWithToken } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import {
  getTestAuthSession,
  requestAsSession,
  setupListingAndLogin,
  testCookie,
  testCsrfToken,
} from "#test-utils/session.ts";

/** Create a JSON POST request for the scan API */
const mockScanRequest = (
  listingId: number,
  body: Record<string, unknown>,
  cookie: string,
  csrfToken: string,
): Request =>
  requestAsSession(
    `/admin/listing/${listingId}/scan`,
    { cookie, csrfToken },
    {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method: "POST",
    },
  );

/** Create listing + attendee and return session + scan-ready token */
const setupScanTest = async (
  name: string,
  email: string,
  listingOverrides = {},
) => {
  const { listing, token } = await createTestAttendeeWithToken(
    name,
    email,
    listingOverrides,
  );
  return {
    listing,
    session: { cookie: await testCookie(), csrfToken: await testCsrfToken() },
    token,
  };
};

/** Send a scan request and parse the JSON result */
const scanAndGetJson = (
  listingId: number,
  body: Record<string, unknown>,
  cookie: string,
  csrfToken: string,
) =>
  assertJson(
    handleRequest(mockScanRequest(listingId, body, cookie, csrfToken)),
    200,
  );

/** Send a scan request using fresh auth cookies (for cross-listing tests) */
const crossListingScanAndGetJson = async (
  listingId: number,
  body: Record<string, unknown>,
) =>
  assertJson(
    handleRequest(
      mockScanRequest(
        listingId,
        body,
        await testCookie(),
        await testCsrfToken(),
      ),
    ),
    200,
  );

/** Create an unauthenticated POST to the scan endpoint */
const unauthScanPost = (
  listingId: number,
  contentType: string,
  body: string,
): Request =>
  new Request(`http://localhost/admin/listing/${listingId}/scan`, {
    body,
    headers: { "content-type": contentType, host: "localhost" },
    method: "POST",
  });

/** Create a scan POST with custom headers (for partial-auth tests) */
const scanPostWithHeaders = (
  listingId: number,
  headers: Record<string, string>,
  body: string,
): Request =>
  new Request(`http://localhost/admin/listing/${listingId}/scan`, {
    body,
    headers: {
      "content-type": "application/json",
      ...headers,
      host: "localhost",
    },
    method: "POST",
  });

/** Setup scan test and execute a scan request, returning the response */
const setupAndScan = async (
  name: string,
  email: string,
  bodyOverrides: Record<string, unknown> = {},
  listingOverrides = {},
) => {
  const { listing, token, session } = await setupScanTest(
    name,
    email,
    listingOverrides,
  );
  const body = { token, ...bodyOverrides };
  const response = await handleRequest(
    mockScanRequest(listing.id, body, session.cookie, session.csrfToken),
  );
  return { listing, response, session, token };
};

/** Setup listing with login and send a scan request */
const setupLoginAndScan = async (
  body: Record<string, unknown>,
  csrfTokenOverride?: string,
) => {
  const { listing, ...session } = await setupListingAndLogin({
    maxAttendees: 10,
  });
  const response = await handleRequest(
    mockScanRequest(
      listing.id,
      body,
      session.cookie,
      csrfTokenOverride ?? session.csrfToken,
    ),
  );
  return { listing, response, session };
};

/** Setup listing with login and send a raw scan POST with session-derived headers */
const setupLoginAndRawScan = async (
  headersFn: (s: {
    cookie: string;
    csrfToken: string;
  }) => Record<string, string>,
  body: string,
) => {
  const { listing, ...session } = await setupListingAndLogin({
    maxAttendees: 10,
  });
  const response = await handleRequest(
    scanPostWithHeaders(listing.id, headersFn(session), body),
  );
  return { listing, response, session };
};

describeWithEnv("QR Scanner", { db: true }, () => {
  describe("Content-Type validation for scan endpoint", () => {
    it("accepts JSON content type for scan endpoint", async () => {
      const { response } = await setupLoginAndScan({ token: "nonexistent" });
      expect(response.status).toBe(404);
      expect((await response.json()).status).toBe("not_found");
    });

    it("rejects non-JSON content type for scan endpoint", async () => {
      const listing = await createTestListing({ maxAttendees: 10 });

      const request = unauthScanPost(
        listing.id,
        "application/x-www-form-urlencoded",
        "token=test",
      );
      await expectApiError(handleRequest(request), 415, "Invalid Content-Type");
    });
  });

  describe("POST /admin/listing/:id/scan", () => {
    const errorLog = setupErrorSpy();

    it("returns Unknown listing when attendee's listing is deleted", async () => {
      const { token } = await createTestAttendeeWithToken(
        "Frank",
        "frank@test.com",
      );
      const listingB = await createTestListing({ maxAttendees: 10 });

      // Point attendee at a non-existent listing to simulate orphan
      await orphanAttendeeBooking(token);

      // Scan from listing B - attendee's listing_id still points to deleted listing A
      const result = await crossListingScanAndGetJson(listingB.id, { token });
      expect(result.status).toBe("wrong_listing");
      expect(result.listingName).toBe("Unknown listing");
    });

    it("returns wrong_listing for attendee from different listing", async () => {
      // Scan token from listing A while on listing B's scanner
      const { listing: listingA, token } = await createTestAttendeeWithToken(
        "Carol",
        "carol@test.com",
      );
      const listingB = await createTestListing({ maxAttendees: 10 });
      const result = await crossListingScanAndGetJson(listingB.id, { token });
      expect(result.status).toBe("wrong_listing");
      expect(result.name).toBe("Carol");
      expect(result.listingName).toBe(listingA.name);
    });

    it("returns refunded status for refunded attendee", async () => {
      const { getAttendeesByTokens } = await import("#db/attendees/tokens.ts");
      const { postAttendeeRefund } = await import("#test-utils/ledger.ts");
      const { listing, token, session } = await setupScanTest(
        "Refund",
        "refund@test.com",
      );

      const attendees = await getAttendeesByTokens([token]);
      await postAttendeeRefund({
        attendeeId: attendees[0]!.id,
        listingId: listing.id,
      });

      const result = await scanAndGetJson(
        listing.id,
        { token },
        session.cookie,
        session.csrfToken,
      );
      expect(result.status).toBe("refunded");
      expect(result.name).toBe("Refund");
    });

    it("returns already_checked_in for checked-in attendee", async () => {
      const { listing, token, session } = await setupAndScan(
        "Bob",
        "bob@test.com",
      );

      // Second scan - already checked in
      const result = await scanAndGetJson(
        listing.id,
        { token },
        session.cookie,
        session.csrfToken,
      );
      expect(result.status).toBe("already_checked_in");
      expect(result.name).toBe("Bob");
      expect(result.quantity).toBe(1);
    });

    it("returns verify_id for non-transferable listing without id_verified", async () => {
      const { response } = await setupAndScan(
        "Alice",
        "alice@test.com",
        {},
        { nonTransferable: true },
      );
      await assertJson(Promise.resolve(response), 200, (result) => {
        expect(result.status).toBe("verify_id");
        expect(result.name).toBe("Alice");
        expect(result.quantity).toBe(1);
      });
    });

    it("returns not_found for invalid token", async () => {
      const { response } = await setupLoginAndScan({
        token: "nonexistent-token",
      });
      await assertJson(Promise.resolve(response), 404, (result) => {
        expect(result.status).toBe("not_found");
      });
    });

    it("returns 401 when not authenticated", async () => {
      const listing = await createTestListing({ maxAttendees: 10 });

      const response = await handleRequest(
        unauthScanPost(
          listing.id,
          "application/json",
          JSON.stringify({ token: "test" }),
        ),
      );

      expect(response.status).toBe(401);
    });

    it("returns 403 for invalid CSRF token", async () => {
      const { response } = await setupLoginAndScan(
        { token: "test" },
        "wrong-csrf-token",
      );

      expect(response.status).toBe(403);
    });

    it("accepts a CSRF token older than the 1-hour default", async () => {
      // Admins keep the scanner page open for a whole listing, so its CSRF
      // token gets an extended window. A token well past the standard 1-hour
      // expiry still checks attendees in.
      const { listing, token, session } = await setupScanTest(
        "Aged",
        "aged@test.com",
      );
      using time = new FakeTime();
      const sessionToken = (await getTestAuthSession()).token;
      const agedToken = await testCsrfToken(session.cookie);
      // Jump halfway into the scanner window — comfortably past the 1-hour
      // default that every other endpoint enforces.
      time.tick(Math.floor(SCANNER_CSRF_MAX_AGE_S / 2) * 1000);

      // The standard CSRF window would already reject this token...
      expect(await verifySignedCsrfToken(agedToken, { sessionToken })).toBe(
        false,
      );

      // ...but the scanner endpoint still accepts it.
      const result = await scanAndGetJson(
        listing.id,
        { token },
        session.cookie,
        agedToken,
      );
      expect(result.status).toBe("checked_in");
      expect(result.name).toBe("Aged");
    });

    it("returns 422 for a missing token in the body", async () => {
      const { response } = await setupLoginAndScan({});
      await expectApiError(Promise.resolve(response), 422, "Missing token");
    });

    it("returns 403 when x-csrf-token header is absent", async () => {
      const { response } = await setupLoginAndRawScan(
        (s) => ({ cookie: s.cookie }),
        JSON.stringify({ token: "test" }),
      );

      expect(response.status).toBe(403);
    });

    it("returns 400 for malformed JSON body", async () => {
      const { response } = await setupLoginAndRawScan(
        (s) => ({ cookie: s.cookie, "x-csrf-token": s.csrfToken }),
        "not valid json{{{",
      );
      await assertJson(Promise.resolve(response), 400, (result) => {
        expect(result.error).toBe("Invalid request body");
      });
    });

    it("returns 500 when private key is unavailable", async () => {
      const { getDb } = await import("#db/client.ts");
      const { settings: s } = await import("#db/settings.ts");

      // Remove wrapped_private_key from settings to make key derivation fail
      await getDb().execute(
        sql`DELETE FROM settings WHERE key = 'wrapped_private_key'`,
      );
      s.invalidateCache();

      const { response } = await setupLoginAndScan({ token: "some-token" });
      await assertJson(Promise.resolve(response), 500, (result) => {
        expect(result.error).toBe("Decryption unavailable");
        // The log names the screen the 500 came from.
        const logged = errorLog.contains("Scanner: private key unavailable");
        expect(logged).toBe(true);
      });
    });

    it("force check-in with deleted listing returns not_found", async () => {
      const { token } = await createTestAttendeeWithToken(
        "Eve",
        "eve@test.com",
      );
      const listingB = await createTestListing({ maxAttendees: 10 });

      // Point attendee at a non-existent listing to simulate orphan
      await orphanAttendeeBooking(token);

      // Force check-in from listing B — listing 99999 doesn't exist,
      // so no entries can be resolved and check-in returns not_found
      const { response } = await setupLoginAndScan({
        force: true,
        listingId: listingB.id,
        token,
      });
      await assertJson(Promise.resolve(response), 404, (json) => {
        expect(json.status).toBe("not_found");
      });
    });
  });
});
