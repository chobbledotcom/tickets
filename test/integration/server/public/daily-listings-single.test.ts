import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { addDays } from "#shared/dates.ts";
import { todayInTz } from "#shared/timezone.ts";
import { createDailyListing } from "#test/integration/server/public/daily-listing.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import {
  expectCheckoutRedirect,
  expectSeeOther,
} from "#test-utils/assertions.ts";
import { submitTicketForm } from "#test-utils/csrf.ts";
import { testDate } from "#test-utils/dates.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { setupStripe } from "#test-utils/settings.ts";

describeWithEnv(
  "server public > daily listings (single ticket)",
  { db: true, triggers: true },
  () => {
    describe("daily listings (single ticket)", () => {
      // A valid bookable date: tomorrow (today + 1 day)
      const validDate = addDays(testDate(todayInTz("UTC")), 1);

      it("GET shows date selector for daily listing", async () => {
        const listing = await createDailyListing();
        await assertPublicHtml(
          `/ticket/${listing.slug}`,
          "Select Date",
          '<select name="date"',
        );
      });

      it("GET shows no-dates message when no dates available", async () => {
        // A daily listing where minimum_days_before > maximum_days_after so
        // the date range is empty (start > end)
        const listing = await createDailyListing({
          bookableDays: ["Monday"],
          maximumDaysAfter: 7,
          minimumDaysBefore: 30,
        });
        await assertPublicHtml(
          `/ticket/${listing.slug}`,
          "No dates are currently available for booking",
        );
      });

      it("POST succeeds for free daily listing with valid date", async () => {
        const listing = await createDailyListing();
        const response = await submitTicketForm(listing.slug, {
          date: validDate,
          email: "daily@example.com",
          name: "Daily User",
        });
        expectSeeOther(response, "https://example.com/thanks");
      });

      it("POST rejects daily listing with missing date", async () => {
        const listing = await createDailyListing();
        const response = await submitTicketForm(listing.slug, {
          email: "daily@example.com",
          name: "Daily User",
        });
        await expectFormError(response, "Please select a valid date");
      });

      it("POST rejects daily listing with invalid date", async () => {
        const listing = await createDailyListing();
        const response = await submitTicketForm(listing.slug, {
          date: "2099-01-01",
          email: "daily@example.com",
          name: "Daily User",
        });
        await expectFormError(response, "Please select a valid date");
      });

      it("POST checks per-date capacity for daily listings", async () => {
        const listing = await createDailyListing({ maxAttendees: 1 });

        // Fill up the date
        await submitTicketForm(listing.slug, {
          date: validDate,
          email: "first@example.com",
          name: "First User",
        });

        // Second booking for same date is rejected by the date-aware gate
        // (#51: the page itself stays live — capacity is a per-date fact).
        const response = await submitTicketForm(listing.slug, {
          date: validDate,
          email: "second@example.com",
          name: "Second User",
        });
        await expectFormError(
          response,
          "no longer has enough spots available",
          409,
        );
      });

      it("POST allows booking different dates at capacity", async () => {
        const listing = await createDailyListing({ maxAttendees: 1 });

        // Book first date
        const response1 = await submitTicketForm(listing.slug, {
          date: validDate,
          email: "first@example.com",
          name: "First User",
        });
        expect(response1.status).toBe(303);

        // Book different date should succeed
        const otherDate = addDays(testDate(todayInTz("UTC")), 2);
        const response2 = await submitTicketForm(listing.slug, {
          date: otherDate,
          email: "second@example.com",
          name: "Second User",
        });
        expect(response2.status).toBe(303);
      });

      it("POST redirects to checkout for paid daily listing", async () => {
        await setupStripe();

        const listing = await createDailyListing({ unitPrice: 500 });

        const response = await submitTicketForm(listing.slug, {
          date: validDate,
          email: "paid@example.com",
          name: "Paid Daily User",
        });
        expectCheckoutRedirect(response);
      });
    });
  },
);
