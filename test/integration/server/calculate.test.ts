/** The `/calculate` running total: the plain quote mechanics — a priced
 * summary, booking-fee extras, PII stripping, the empty prompt, CSRF
 * rejection, sold-out answer tiers, capacity, and unknown slugs. Package,
 * promo-code, and deposit quotes live in focused files beside this one. */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { records } from "#db/record-table.ts";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import { formatCurrency } from "#shared/currency.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { postRunningTotal, quoteTicketHtml } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { setupAnswerTier } from "#test-utils/modifiers.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import { createStripeListing } from "#test-utils/stripe-listing.ts";

describeWithEnv("server (/calculate running total)", { db: true }, () => {
  it("returns a priced summary for a valid selection", async () => {
    const listing = await createStripeListing({
      maxQuantity: 5,
      name: "Adult Ticket",
      unitPrice: 1500,
    });

    const response = await postRunningTotal(listing.slug, listing.slug, {
      [`quantity${listing.id}`]: "1",
    });
    expect(response.status).toBe(200);

    const html = await response.text();
    expectIncludesAll(html, [
      "Adult Ticket",
      formatCurrency(1500),
      "order-summary-total",
      "Total",
    ]);
  });

  it("prices a multi-unit line with a booking-fee extra line", async () => {
    await settings.update.bookingFee("10");
    const listing = await createStripeListing({
      maxQuantity: 5,
      name: "Workshop",
      unitPrice: 1000,
    });

    const html = await (
      await postRunningTotal(listing.slug, listing.slug, {
        [`quantity${listing.id}`]: "2",
      })
    ).text();

    // Two units priced as one line, labelled with the quantity.
    expectIncludesAll(html, [
      "2× Workshop",
      // Order fee (10% of 2000) added as an extra line.
      "Order fee",
      formatCurrency(200),
      // Total = 2000 + 200 booking fee.
      formatCurrency(2200),
    ]);
  });

  it("totals without any contact details (PII is stripped)", async () => {
    const listing = await createStripeListing({
      maxQuantity: 5,
      name: "Free Entry",
      unitPrice: 0,
    });

    // No name/email/phone sent — a quote must not require them.
    const response = await postRunningTotal(listing.slug, listing.slug, {
      [`quantity${listing.id}`]: "3",
    });
    expect(response.status).toBe(200);
    assertStringIncludes(await response.text(), "Free Entry");
  });

  it("shows a prompt when nothing is selected", async () => {
    const listing = await createTestListing({ maxQuantity: 5, name: "Seat" });

    const response = await postRunningTotal(listing.slug, listing.slug, {
      [`quantity${listing.id}`]: "0",
    });
    expect(response.status).toBe(422);
    const html = await response.text();
    expectIncludesAll(html, [
      "order-summary-message",
      "Please select at least one ticket",
    ]);
  });

  it("rejects an invalid CSRF token", async () => {
    const listing = await createTestListing({ maxQuantity: 5, name: "Seat" });

    const response = await handleRequest(
      mockFormRequest(`/calculate/${listing.slug}`, {
        csrfToken: "not-a-real-token",
        [`quantity${listing.id}`]: "1",
      }),
    );
    expect(response.status).toBe(403);
    assertStringIncludes(await response.text(), "order-summary-message");
  });

  it("rejects a sold-out answer tier in the quote", async () => {
    const listing = await createStripeListing({ maxAttendees: 50 });
    // A stock-limited answer tier with no stock left, selected by the quote.
    const { answerId, modifierId, questionId } = await setupAnswerTier(listing);

    const selection = {
      [`question${questionId}`]: String(answerId),
      [`quantity${listing.id}`]: "1",
    };
    const response = await postRunningTotal(
      listing.slug,
      listing.slug,
      selection,
    );
    expect(response.status).toBe(409);
    assertStringIncludes(await response.text(), "no longer available");

    await records.modifiers.update(modifierId, { minVisits: 1 });
    assert(
      !(await quoteTicketHtml(listing.slug, selection)).includes(
        "no longer available",
      ),
    );
  });

  it("reports unavailable tickets when capacity is exhausted", async () => {
    const listing = await createStripeListing({
      maxQuantity: 5,
      name: "Capped",
      unitPrice: 1000,
    });

    // Simulate capacity exhausted between page load and the quote (e.g. a dated
    // group day filling up), as the submit path's availability check would catch.
    const { attendeesApi } = await import("#db/attendees/api.ts");
    using _mockBatch = stub(attendeesApi, "checkBatchAvailability", () =>
      Promise.resolve(false),
    );
    const response = await postRunningTotal(listing.slug, listing.slug, {
      [`quantity${listing.id}`]: "1",
    });
    expect(response.status).toBe(409);
    const html = await response.text();
    assertStringIncludes(html, "no longer available");
    assert(!html.includes("order-summary-total"));
  });

  it("returns 404 for an unknown single slug", async () => {
    const response = await handleRequest(
      mockFormRequest("/calculate/does-not-exist", {}),
    );
    expect(response.status).toBe(404);
  });

  it("returns 404 for unknown multi slugs without a group fallback", async () => {
    const response = await handleRequest(
      mockFormRequest("/calculate/missing-a+missing-b", {}),
    );
    expect(response.status).toBe(404);
  });
});
