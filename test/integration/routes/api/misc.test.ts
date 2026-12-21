import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import {
  bookListing,
  describePublicApi,
  expectBookedTo,
  expectCorsHeaders,
  fetchAvailability,
  fetchListingBySlug,
  fetchListingsList,
} from "#test-utils/api/helpers.ts";
import {
  createHiddenPackageGroup,
  createTestGroup,
} from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { jsonRequest } from "#test-utils/request.ts";

describePublicApi(() => {
  describe("OPTIONS /api/*", () => {
    it("returns 204 with CORS headers for listings", async () => {
      const response = await handleRequest(
        jsonRequest("/api/listings", { method: "OPTIONS" }),
      );
      expect(response.status).toBe(204);
      expectCorsHeaders(response);
      expect(response.headers.get("access-control-allow-methods")).toBe(
        "GET, POST, OPTIONS",
      );
      expect(response.headers.get("access-control-allow-headers")).toBe(
        "content-type",
      );
    });

    it("returns 204 for listing slug path", async () => {
      const response = await handleRequest(
        jsonRequest("/api/listings/test-slug", { method: "OPTIONS" }),
      );
      expect(response.status).toBe(204);
      expectCorsHeaders(response);
    });

    it("returns 204 for availability path", async () => {
      const response = await handleRequest(
        jsonRequest("/api/listings/test-slug/availability", {
          method: "OPTIONS",
        }),
      );
      expect(response.status).toBe(204);
      expectCorsHeaders(response);
    });

    it("returns 204 for book path", async () => {
      const response = await handleRequest(
        jsonRequest("/api/listings/test-slug/book", { method: "OPTIONS" }),
      );
      expect(response.status).toBe(204);
      expectCorsHeaders(response);
    });
  });

  it("exposes Allow on a wrong method before it checks the body type", async () => {
    for (const [path, method, allow] of [
      ["/api/listings", "POST", "GET, OPTIONS"],
      ["/api/listings/test/book", "GET", "OPTIONS, POST"],
    ] as const) {
      const response = await handleRequest(jsonRequest(path, { method }));
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe(allow);
      expectCorsHeaders(response);
      expect(response.headers.get("access-control-expose-headers")).toBe(
        "Allow",
      );
      expect(response.headers.get("content-security-policy")).toContain(
        "frame-ancestors 'none'",
      );
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    }
  });

  it("does not claim an unknown API path on a POST without a media type", async () => {
    const response = await handleRequest(
      jsonRequest("/api/listings/test/unknown", { method: "POST" }),
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("allow")).toBeNull();
  });

  describe("API disabled", () => {
    it("returns 404 when public API setting is disabled", async () => {
      await settings.update.showPublicApi(false);
      const response = await handleRequest(jsonRequest("/api/listings"));
      expect(response.status).toBe(404);
    });
  });

  describe("booking listing_id manipulation", () => {
    /** A booking `target` and a decoy `other`, both 50-seat, for the tests that
     *  must ignore an id/slug injected into the JSON body. */
    const targetAndDecoy = async () => {
      const target = await createTestListing({ maxAttendees: 50 });
      const other = await createTestListing({ maxAttendees: 50 });
      return { other, target };
    };

    it("ignores listing_id in JSON body", async () => {
      const { other, target } = await targetAndDecoy();

      const { response } = await bookListing(target.slug, {
        email: "mallory@example.com",
        listing_id: other.id,
        name: "Mallory",
        quantity: 1,
      });
      expect(response.status).toBe(200);

      // Verify booking went to target (URL slug), not other (injected id)
      await expectBookedTo(target.id, other.id);
    });

    it("returns 404 for non-existent slug even with valid listing_id in body", async () => {
      const listing = await createTestListing({ maxAttendees: 50 });

      const { response } = await bookListing("nonexistent", {
        email: "mallory@example.com",
        listing_id: listing.id,
        name: "Mallory",
      });
      expect(response.status).toBe(404);

      // Verify no booking was created
      const { getAttendeesRaw } = await import(
        "#test-utils/db-helpers/attendees.ts"
      );
      const attendees = await getAttendeesRaw(listing.id);
      expect(attendees.length).toBe(0);
    });

    it("ignores slug field in JSON body", async () => {
      const { other, target } = await targetAndDecoy();

      const { response } = await bookListing(target.slug, {
        email: "mallory@example.com",
        name: "Mallory",
        quantity: 1,
        slug: other.slug,
      });
      expect(response.status).toBe(200);

      // Booking goes to URL slug, body slug is ignored
      await expectBookedTo(target.id, other.id);
    });
  });

  describe("package concealment stays within package booking", () => {
    /** A concealing package with one member listing. */
    const hiddenPackageMember = async () => {
      const group = await createHiddenPackageGroup("Hidden Bundle");
      return createTestListing({ groupId: group.id, name: "Secret Member" });
    };

    it("lists the bundle and the standalone member", async () => {
      const member = await hiddenPackageMember();
      const { listings } = await fetchListingsList();
      assertArrayIncludes(
        listings.map((listing) => listing.slug),
        [member.slug],
      );
      const raw = await (
        await handleRequest(jsonRequest("/api/listings"))
      ).json();
      expect(raw.packages).toHaveLength(1);
      expect(raw.packages[0].name).toBe("Hidden Bundle");
      expect(raw.packages[0].url).toBe(`/ticket/${raw.packages[0].slug}`);
    });

    it("serves the member's detail, availability and book endpoints", async () => {
      const member = await hiddenPackageMember();
      expect((await fetchListingBySlug(member.slug)).response.status).toBe(200);
      expect((await fetchAvailability(member.slug)).response.status).toBe(200);
      expect((await bookListing(member.slug)).response.status).toBe(200);
    });

    it("a VISIBLE package member stays listable and bookable", async () => {
      const group = await createTestGroup({ isPackage: true, name: "Open" });
      const member = await createTestListing({
        groupId: group.id,
        maxAttendees: 10,
        name: "Open Member",
      });
      const { listings } = await fetchListingsList();
      assertArrayIncludes(
        listings.map((l) => l.slug),
        [member.slug],
      );
      expect((await fetchListingBySlug(member.slug)).response.status).toBe(200);
    });
  });
});
