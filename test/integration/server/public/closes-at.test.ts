/**
 * Tests for the registration-deadline branches on the public ticket pages
 * GET /ticket/:slug(+…) — the closed render branches
 * POST /ticket/:slug(+…) — refusal when closing passed mid-submission
 *
 * Sits beside the story `@story:bookings.when-booking-closes`: the story
 * owns the customer's journey through the real pages, so these own the
 * branch cover — the closed render for a single listing and for a joint
 * page, the per-listing closed label beside an open one, and the
 * closed-while-submitting refusal for both page shapes. The open renders
 * (future or unset deadline) need no dedicated test: every other ticket
 * page test renders one.
 */

import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { extractCsrfToken } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestListing,
  futureCloseTime,
  pastCloseTime,
  updateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { mockFormRequest, mockRequest } from "#test-utils/request.ts";

/** POSTs `formData` to `path` after closing `listingIdToClose` mid-submission
 * (having already fetched a valid CSRF token while it was still open) and
 * asserts the "closed while you were submitting" flash — the shared shape
 * behind both the single-ticket and ticket race-condition tests below. */
const expectClosesDuringSubmission = async (
  path: string,
  formData: Record<string, string>,
  listingIdToClose: number,
): Promise<void> => {
  const getResponse = await handleRequest(mockRequest(path));
  const csrfToken = extractCsrfToken(await getResponse.text());
  if (!csrfToken) throw new Error("No CSRF token");

  await updateTestListing(listingIdToClose, { closesAt: pastCloseTime() });

  const response = await handleRequest(
    mockFormRequest(path, { ...formData, csrfToken }, `csrfToken=${csrfToken}`),
  );
  expect(response.status).toBe(302);
  expectFlash(
    response,
    expect.stringContaining(
      "Sorry, registration closed while you were submitting.",
    ),
    false,
  );
};

describeWithEnv(
  "server public > closes_at",
  { db: true, triggers: true },
  () => {
    describe("closes_at (single ticket)", () => {
      it("shows 'This listing is closed.' when closes_at is in the past", async () => {
        const listing = await createTestListing({
          closesAt: pastCloseTime(),
        });

        const response = await handleRequest(
          mockRequest(`/ticket/${listing.slug}`),
        );
        const html = await expectHtmlResponse(
          response,
          200,
          "This listing is closed.",
        );
        assert(!html.includes("Continue"));
      });

      it("shows 'registration closed while you were submitting' on POST when closes_at is past", async () => {
        // Create listing with future closes_at so we can get CSRF token
        const listing = await createTestListing({
          closesAt: futureCloseTime(),
        });

        await expectClosesDuringSubmission(
          `/ticket/${listing.slug}`,
          {
            email: "test@example.com",
            name: "Test User",
            [`quantity${listing.id}`]: "1",
          },
          listing.id,
        );
      });
    });

    describe("closes_at (ticket)", () => {
      it("shows 'This listing is closed.' when all listings are closed", async () => {
        const pastDate = pastCloseTime();
        const listing1 = await createTestListing({ closesAt: pastDate });
        const listing2 = await createTestListing({ closesAt: pastDate });

        const html = await assertPublicHtml(
          `/ticket/${listing1.slug}+${listing2.slug}`,
          "This listing is closed.",
        );
        // The story owns the customer-facing claim; this owns the render
        // branch: a fully-closed page carries no booking controls at all.
        assert(!html.includes("Continue"));
        assert(!html.includes(`name="quantity${listing1.id}"`));
      });

      it("shows 'Closed' label for individual closed listing in ticket", async () => {
        const listing1 = await createTestListing({
          closesAt: pastCloseTime(),
        });
        const listing2 = await createTestListing();

        await assertPublicHtml(
          `/ticket/${listing1.slug}+${listing2.slug}`,
          "Closed",
          listing2.name, // open listing shows form
        );
      });

      it("shows error on POST when listing closes during submission", async () => {
        // Create two listings, one will close during submission
        const listing1 = await createTestListing({
          closesAt: futureCloseTime(),
        });
        const listing2 = await createTestListing();

        await expectClosesDuringSubmission(
          `/ticket/${listing1.slug}+${listing2.slug}`,
          {
            email: "test@example.com",
            name: "Test User",
            [`quantity${listing1.id}`]: "1",
            [`quantity${listing2.id}`]: "1",
          },
          listing1.id,
        );
      });
    });
  },
);
