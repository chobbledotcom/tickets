import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import { MAX_BOOKING_ATTEMPTS } from "#shared/limits.ts";
import {
  bookListing,
  describePublicApi,
  expectCorsHeaders,
  rawPostRequest,
} from "#test-utils/api/helpers.ts";
import { assertJson } from "#test-utils/assertions.ts";
import { createTestAttendeeDirect } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";

describePublicApi(() => {
  describe("POST /api/listings/:slug/book", () => {
    it("creates booking for free listing", async () => {
      const listing = await createTestListing({ maxAttendees: 10 });
      const { response, body } = await bookListing(listing.slug);
      expect(response.status).toBe(200);
      expect(body.booking?.ticketToken).toMatch(/^[0-9A-F]{10}$/);
      expect(body.booking?.ticketUrl).toContain(body.booking?.ticketToken);
      expectCorsHeaders(response);
    });

    it("rate-limits booking after too many attempts from one IP", async () => {
      const listing = await createTestListing({ maxAttendees: 100 });
      // All test requests share the "direct" fallback IP, so the per-IP counter
      // fills up. The first MAX_BOOKING_ATTEMPTS succeed; the next is blocked.
      for (let i = 0; i < MAX_BOOKING_ATTEMPTS; i++) {
        const { response } = await bookListing(listing.slug, {
          email: `booker${i}@test.com`,
          name: `Booker ${i}`,
        });
        expect(response.status).toBe(200);
      }
      const { response, body } = await bookListing(listing.slug, {
        email: "blocked@test.com",
        name: "Blocked",
      });
      expect(response.status).toBe(429);
      expect(body.error).toMatch(/too many/i);
    });

    it("returns 404 for non-existent listing", async () => {
      const { response } = await bookListing("nonexistent");
      expect(response.status).toBe(404);
    });

    it("rejects an explicit quantity of 0 instead of booking one ticket", async () => {
      const listing = await createTestListing({ maxAttendees: 10 });
      const { response, body } = await bookListing(listing.slug, {
        email: "zero@test.com",
        name: "Zero",
        quantity: 0,
      });
      // A quantity-0 line is admin-only — the public API must never coerce 0 to a
      // one-ticket booking.
      expect(response.status).toBe(422);
      expect(body.error).toMatch(/quantity/i);
      expectCorsHeaders(response);
      const { getAttendeesRaw } = await import(
        "#test-utils/db-helpers/attendees.ts"
      );
      expect((await getAttendeesRaw(listing.id)).length).toBe(0);
    });

    it("rejects customisable-days listings (must book via the website)", async () => {
      const listing = await createTestListing({
        customisableDays: true,
        dayPrices: { 1: 1000, 2: 1800 },
        durationDays: 2,
        maxAttendees: 10,
      });
      const { response, body } = await bookListing(listing.slug, {
        email: "alice@test.com",
        name: "Alice",
      });
      expect(response.status).toBe(422);
      assertStringIncludes(body.error ?? "", "website");
    });

    it("returns 422 when required name is missing", async () => {
      const listing = await createTestListing({ maxAttendees: 10 });
      const { response, body } = await bookListing(listing.slug, {
        email: "alice@test.com",
        name: undefined,
      });
      expect(response.status).toBe(422);
      expect(body.error).toBe("Your Name is required");
    });

    it("returns 422 when required email is missing", async () => {
      const listing = await createTestListing({
        fields: "email",
        maxAttendees: 10,
      });
      const { response, body } = await bookListing(listing.slug, {
        email: undefined,
        name: "Alice",
      });
      expect(response.status).toBe(422);
      expect(body.error).toBe("Your Email is required");
    });

    it("returns 409 when listing is at capacity", async () => {
      const listing = await createTestListing({ maxAttendees: 1 });
      await createTestAttendeeDirect(listing.id, "First", "first@test.com");
      const { response, body } = await bookListing(listing.slug, {
        email: "second@test.com",
        name: "Second",
      });
      expect(response.status).toBe(409);
      expect(body.error).toMatch(/not enough spots/);
    });

    for (const [title, body, status] of [
      ["malformed JSON", "not valid json{{{", 400],
      ["a null body", "null", 422],
      ["an array body", "[1,2,3]", 422],
    ] as const) {
      it(`returns ${status} for ${title}`, async () => {
        const listing = await createTestListing({ maxAttendees: 10 });
        const response = await handleRequest(
          rawPostRequest(listing.slug, "application/json", body),
        );
        expectCorsHeaders(response);
        await assertJson(Promise.resolve(response), status, (parsed) => {
          expect(parsed.error).toBe("Invalid JSON body");
        });
      });
    }

    it("returns 415 for wrong content-type", async () => {
      const listing = await createTestListing({ maxAttendees: 10 });
      const response = await handleRequest(
        rawPostRequest(
          listing.slug,
          "application/x-www-form-urlencoded",
          "name=Alice&email=alice@test.com",
        ),
      );
      expect(response.status).toBe(415);
      expectCorsHeaders(response);
    });

    it("respects quantity parameter", async () => {
      const listing = await createTestListing({
        maxAttendees: 10,
        maxQuantity: 5,
      });
      const { response, body } = await bookListing(listing.slug, {
        email: "alice@test.com",
        name: "Alice",
        quantity: 3,
      });
      expect(response.status).toBe(200);
      expect(body.booking?.ticketToken).toMatch(/^[0-9A-F]{10}$/);
    });

    it("rejects a quantity above max_quantity instead of clamping it", async () => {
      const listing = await createTestListing({
        maxAttendees: 100,
        maxQuantity: 2,
      });
      const { response } = await bookListing(listing.slug, {
        email: "alice@test.com",
        name: "Alice",
        quantity: 99,
      });
      // Should refuse — the form's select never offers more than 2
      expect(response.status).toBe(422);
    });

    it("returns 409 when registration is closed", async () => {
      const pastDate = new Date(Date.now() - 60000).toISOString().slice(0, 16);
      const listing = await createTestListing({
        closesAt: pastDate,
        maxAttendees: 10,
      });
      const { response, body } = await bookListing(listing.slug);
      expect(response.status).toBe(409);
      expect(body.error).toMatch(/closed/i);
    });
  });
});
