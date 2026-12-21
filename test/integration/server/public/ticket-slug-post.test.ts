import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import { twoListingsAttendees } from "#test/integration/server/attendee-read-helpers.ts";
import { expectBasicTicketBookingRedirectsToThanks } from "#test/integration/server/public/basic-ticket-booking.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { expectReservedRedirectWithTokens } from "#test-utils/assertions.ts";
import {
  expectMissingCsrfRejected,
  extractCsrfToken,
  submitTicketForm,
} from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import {
  createTestListing,
  deactivateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { mockFormRequest, mockRequest } from "#test-utils/request.ts";

describeWithEnv(
  "server public > ticket slug POST",
  { db: true, triggers: true },
  () => {
    describe("POST /ticket/:slug", () => {
      it("returns 404 for non-existent slug", async () => {
        const response = await handleRequest(
          mockFormRequest("/ticket/non-existent", {
            email: "john@example.com",
            name: "John",
          }),
        );
        expect(response.status).toBe(404);
      });

      it("processes registration for group slug", async () => {
        const group = await createTestGroup({
          name: "Post Group",
          slug: "post-group",
        });
        const listing1 = await createTestListing({
          groupId: group.id,
          maxAttendees: 50,
          maxQuantity: 5,
          name: "Post Group Listing 1",
        });
        const listing2 = await createTestListing({
          groupId: group.id,
          maxAttendees: 50,
          maxQuantity: 5,
          name: "Post Group Listing 2",
        });

        const getResponse = await handleRequest(
          mockRequest(`/ticket/${group.slug}`),
        );
        const csrfToken = extractCsrfToken(await getResponse.text());
        if (!csrfToken) throw new Error("Failed to get CSRF token");

        const response = await handleRequest(
          mockFormRequest(
            `/ticket/${group.slug}`,
            {
              email: "group@example.com",
              name: "Group User",
              [`quantity${listing1.id}`]: "1",
              [`quantity${listing2.id}`]: "2",
              csrfToken,
            },
            `csrfToken=${csrfToken}`,
          ),
        );
        expectReservedRedirectWithTokens(response);

        const [attendees1, attendees2] = await twoListingsAttendees(
          listing1.id,
          listing2.id,
        );
        expect(attendees1.length).toBe(1);
        expect(attendees1[0]?.quantity).toBe(1);
        expect(attendees2.length).toBe(1);
        expect(attendees2[0]?.quantity).toBe(2);
      });

      it("rejects group registration when group capacity exceeded", async () => {
        const group = await createTestGroup({
          maxAttendees: 3,
          name: "Cap Group",
          slug: "cap-group",
        });
        const listing1 = await createTestListing({
          groupId: group.id,
          maxAttendees: 10,
          maxQuantity: 5,
          name: "Cap Listing 1",
        });
        const listing2 = await createTestListing({
          groupId: group.id,
          maxAttendees: 10,
          maxQuantity: 5,
          name: "Cap Listing 2",
        });

        // First booking: 2 on listing1 — should succeed (group: 2/3)
        const getResponse1 = await handleRequest(
          mockRequest(`/ticket/${group.slug}`),
        );
        const csrfToken1 = extractCsrfToken(await getResponse1.text());
        if (!csrfToken1) throw new Error("Failed to get CSRF token");
        const r1 = await handleRequest(
          mockFormRequest(
            `/ticket/${group.slug}`,
            {
              email: "first@example.com",
              name: "First User",
              [`quantity${listing1.id}`]: "2",
              [`quantity${listing2.id}`]: "0",
              csrfToken: csrfToken1,
            },
            `csrfToken=${csrfToken1}`,
          ),
        );
        expectReservedRedirectWithTokens(r1);

        // Second booking: 1 on listing1 + 1 on listing2 — should fail (group: 2+2=4 > 3)
        const getResponse2 = await handleRequest(
          mockRequest(`/ticket/${group.slug}`),
        );
        const csrfToken2 = extractCsrfToken(await getResponse2.text());
        if (!csrfToken2) throw new Error("Failed to get CSRF token");
        const r2 = await handleRequest(
          mockFormRequest(
            `/ticket/${group.slug}`,
            {
              email: "second@example.com",
              name: "Second User",
              [`quantity${listing1.id}`]: "1",
              [`quantity${listing2.id}`]: "1",
              csrfToken: csrfToken2,
            },
            `csrfToken=${csrfToken2}`,
          ),
        );
        // The first atomic insert (listing1 qty=1) succeeds (group: 3/3),
        // but the second (listing2 qty=1) fails because group is now full
        await expectFormError(r2, "no longer has enough spots available", 409);
      });

      it("returns 404 for inactive listing", async () => {
        const listing = await createTestListing({
          maxAttendees: 50,
          thankYouUrl: "https://example.com",
        });
        // Deactivate the listing
        await deactivateTestListing(listing.id);
        const response = await handleRequest(
          mockFormRequest(`/ticket/${listing.slug}`, {
            email: "john@example.com",
            name: "John",
          }),
        );
        expect(response.status).toBe(404);
      });

      it("rejects missing CSRF before a sold-out order", async () => {
        const listing = await createTestListing({
          maxAttendees: 1,
          thankYouUrl: "",
        });
        const booked = await submitTicketForm(listing.slug, {
          email: "john@example.com",
          name: "John",
        });
        expectReservedRedirectWithTokens(booked);
        await expectMissingCsrfRejected(`/ticket/${listing.slug}`, {
          [`quantity${listing.id}`]: "1",
        });
      });

      it("discards all submitted fields on CSRF failure", async () => {
        const listing = await createTestListing({
          maxAttendees: 50,
          thankYouUrl: "https://example.com",
        });
        const html = await expectMissingCsrfRejected(
          `/ticket/${listing.slug}`,
          {
            email: "john@example.com",
            name: "John Doe",
          },
        );
        expect(html).not.toContain("John Doe");
        expect(html).not.toContain("john@example.com");
        expect(extractCsrfToken(html)).toMatch(/^s1\./);
      });

      it("does not leak saved form data into subsequent GET request", async () => {
        const listing = await createTestListing({
          maxAttendees: 50,
          thankYouUrl: "https://example.com",
        });
        // A forged submission must not affect a later request.
        await handleRequest(
          mockFormRequest(`/ticket/${listing.slug}`, {
            email: "stale@example.com",
            name: "Stale Name",
          }),
        );
        // Second: GET the same page — stale values must not appear
        const getResponse = await handleRequest(
          mockRequest(`/ticket/${listing.slug}`),
        );
        const html = await getResponse.text();
        assert(!html.includes("Stale Name"));
        assert(!html.includes("stale@example.com"));
      });

      it("does not leak saved form data from validation error into next POST", async () => {
        const listing = await createTestListing({
          maxAttendees: 50,
          thankYouUrl: "https://example.com",
        });
        // First: POST with missing name to trigger validation error
        await submitTicketForm(listing.slug, {
          email: "first@example.com",
          name: "",
        });
        // Second: POST with different data and its own validation error
        const response = await submitTicketForm(listing.slug, {
          email: "second@example.com",
          name: "",
        });
        const html = await expectFormError(response, "Your Name is required");
        expect(html).toContain("second@example.com");
        expect(html).not.toContain("first@example.com");
      });

      it("validates required fields", async () => {
        const listing = await createTestListing({
          maxAttendees: 50,
          thankYouUrl: "https://example.com",
        });
        const response = await submitTicketForm(listing.slug, {
          email: "",
          name: "",
        });
        await expectFormError(response, "Your Name is required");
      });

      it("validates name is required", async () => {
        const listing = await createTestListing({
          maxAttendees: 50,
          thankYouUrl: "https://example.com",
        });
        const response = await submitTicketForm(listing.slug, {
          email: "john@example.com",
          name: "   ",
        });
        await expectFormError(response, "Your Name is required");
      });

      it("validates email is required", async () => {
        const listing = await createTestListing({
          maxAttendees: 50,
          thankYouUrl: "https://example.com",
        });
        const response = await submitTicketForm(listing.slug, {
          email: "   ",
          name: "John",
        });
        await expectFormError(response, "Your Email is required");
      });

      it("creates attendee and redirects to thank you page", async () => {
        await expectBasicTicketBookingRedirectsToThanks();
      });

      it("shows order success for purchase_only listing", async () => {
        const listing = await createTestListing({
          maxAttendees: 50,
          purchaseOnly: true,
          thankYouUrl: "",
        });
        const response = await submitTicketForm(listing.slug, {
          email: "jane@example.com",
          name: "Jane Doe",
        });
        expectReservedRedirectWithTokens(response);
        const location = response.headers.get("location") || "";
        assertStringIncludes(location, "/ticket/reserved?tokens=");

        // Follow the redirect and check the success page
        const successResponse = await handleRequest(mockRequest(location));
        const html = await successResponse.text();
        assertStringIncludes(html, "Thank you for your order");
      });

      it("rejects when listing is full", async () => {
        const listing = await createTestListing({
          maxAttendees: 1,
          thankYouUrl: "https://example.com",
        });
        await submitTicketForm(listing.slug, {
          email: "john@example.com",
          name: "John",
        });

        const response = await submitTicketForm(listing.slug, {
          email: "jane@example.com",
          name: "Jane",
        });
        await expectFormError(response, "not enough spots available", 409);
      });

      it("lists the allowed methods for the ticket route", async () => {
        const listing = await createTestListing({
          maxAttendees: 50,
          thankYouUrl: "https://example.com",
        });
        const response = await awaitTestRequest(`/ticket/${listing.slug}`, {
          method: "PUT",
        });
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET, POST");
      });
    });
  },
);
