/**
 * Tests for the QR-book scan handler and its price-override plumbing.
 *
 * Covers three behaviours:
 *  - Error paths (missing/invalid/expired token, unknown listing)
 *  - Pre-fill rendering when the listing still needs user input
 *  - Skip-to-Stripe when all required data is carried in the signed token
 *  - Price override on POST for fixed-price listings
 *
 * Sits beside the story `@story:bookings.booking-from-a-code-on-the-door`: these
 * own the branch cover, and the cases needing a fake clock or a hand-signed
 * token the organiser's page would never produce.
 */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import { addDays } from "#shared/dates/index.ts";
import {
  buildQrBookPayload,
  QR_TOKEN_MAX_AGE_S,
  signQrBookToken,
} from "#shared/qr/token.ts";
import { todayInTz } from "#shared/timezone/index.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { hasInputWithValue } from "#test-utils/csrf.ts";
import { testDate } from "#test-utils/dates.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import { mockRequest } from "#test-utils/request.ts";
import {
  bookToken,
  expectStripeRedirect,
  qrBookPath,
  scanRequest,
  scanWithCheckoutResult,
  scanWithStripe,
  withStripe,
} from "./qr-book/helpers.ts";

/** A daily listing one day from now, signed into a QR booking request for
 *  the given value. The two QR-date tests share the whole setup; each makes
 *  its own request so the Stripe mock can wrap the call. */
const qrTomorrowSetup = async (
  fields: string,
  maxAttendees: number,
  value: number,
): Promise<{ path: string; tomorrow: DateString }> => {
  const listing = await createDailyTestListing({
    fields,
    maxAttendees,
    unitPrice: 500,
  });
  const tomorrow = addDays(testDate(todayInTz(settings.timezone)), 1);
  const token = await signQrBookToken(
    listing.slug,
    buildQrBookPayload({ date: tomorrow, name: "Ada", value }),
  );
  return { path: qrBookPath(listing.slug, token), tomorrow };
};

describeWithEnv("QR booking", { db: true }, () => {
  describe("error paths", () => {
    it("missing ?t= token renders the error page", async () => {
      const listing = await createTestListing({ maxAttendees: 10 });
      const response = await handleRequest(
        mockRequest(`/ticket/${listing.slug}/qr-book`),
      );
      expect(response.status).toBe(400);
      const body = await response.text();
      expectIncludesAll(body, [
        "expired or invalid",
        `/ticket/${listing.slug}`,
      ]);
    });

    it("unknown listing slug renders the error page", async () => {
      const response = await scanRequest(
        { slug: "unknown-slug" },
        {
          name: "Ada",
        },
      );
      expect(response.status).toBe(404);
    });

    it("expired token renders the error page", async () => {
      const listing = await createTestListing({
        maxAttendees: 10,
        unitPrice: 500,
      });
      using time = new FakeTime(1_700_000_000_000);
      const token = await bookToken(listing.slug, { name: "Ada", value: 500 });
      time.tick((QR_TOKEN_MAX_AGE_S + 30) * 1000);
      const response = await awaitTestRequest(qrBookPath(listing.slug, token));
      expect(response.status).toBe(400);
    });

    const rejectedDailyScans: readonly [
      name: string,
      payload: Parameters<typeof bookToken>[1],
    ][] = [
      // An un-bookable date and no date at all both reach the error page.
      [
        "daily listing with an un-bookable date is rejected",
        { date: "1999-01-01", name: "Ada", value: 500 },
      ],
      [
        "daily listing with no date in the token is rejected",
        { name: "Ada", value: 500 },
      ],
    ];

    for (const [name, payload] of rejectedDailyScans) {
      it(name, async () => {
        const listing = await createDailyTestListing({ unitPrice: 500 });
        expect((await scanRequest(listing, payload)).status).toBe(400);
      });
    }
  });

  describe("pre-fill rendering", () => {
    it("pre-fills custom_price input for can_pay_more listings", async () => {
      const listing = await createTestListing({
        canPayMore: true,
        fields: "email",
        maxAttendees: 10,
        maxPrice: 10000,
        unitPrice: 500,
      });
      const token = await bookToken(listing.slug, {
        name: "Ada",
        value: 2500,
      });
      const response = await awaitTestRequest(qrBookPath(listing.slug, token));
      const body = await response.text();
      expect(hasInputWithValue(body, `customPrice${listing.id}`, "25.00")).toBe(
        true,
      );
    });

    it("pre-fills a signed zero price for can_pay_more listings", async () => {
      const listing = await createTestListing({
        canPayMore: true,
        fields: "email",
        maxAttendees: 10,
        maxPrice: 10000,
        unitPrice: 0,
      });
      const response = await scanRequest(listing, {
        name: "Ada",
        value: 0,
      });
      const body = await response.text();

      expect(hasInputWithValue(body, `customPrice${listing.id}`, "0.00")).toBe(
        true,
      );
    });

    it("pre-fills quantity for the listing row", async () => {
      const listing = await createTestListing({
        fields: "email",
        maxAttendees: 10,
        maxQuantity: 5,
        unitPrice: 500,
      });
      const response = await scanRequest(listing, {
        name: "Ada",
        quantity: 3,
        value: 500,
      });
      const body = await response.text();
      expect(body).toMatch(/<option value="3"\s+selected>/);
    });

    it("pre-fills the daily date selector", async () => {
      const { path, tomorrow } = await qrTomorrowSetup("email", 1, 500);
      const response = await awaitTestRequest(path);
      const body = await response.text();
      expect(body).toMatch(new RegExp(`value="${tomorrow}"\\s+selected`));
    });
  });

  describe("skip-to-Stripe", () => {
    /** A listing that asks for no extra field at one fixed price. */
    const fixedListing = () =>
      createTestListing({
        fields: "",
        maxAttendees: 10,
        unitPrice: 500,
      });

    /** A two-day customisable listing: the scan renders the day-count form. */
    const customisableListing = (
      overrides: Parameters<typeof createTestListing>[0] = {},
    ) =>
      createTestListing({
        customisableDays: true,
        dayPrices: { 1: 1000, 2: 1800 },
        durationDays: 2,
        fields: "",
        maxAttendees: 10,
        ...overrides,
      });

    /** Scan `listing` and assert the form renders instead of starting
     *  checkout. Returns the form HTML for a caller to assert on. */
    const expectScanFormOnly = async (
      listing: { slug: string },
      payload: Parameters<typeof bookToken>[1] | undefined,
    ): Promise<string> => {
      let html = "";
      await withStripe(async (stripe) => {
        const response = await scanRequest(listing, payload);
        expect(response.status).toBe(200);
        expect(stripe.calls()).toBe(0);
        html = await response.text();
      });
      return html;
    };

    const formScans: readonly [
      name: string,
      overrides: Parameters<typeof createTestListing>[0],
      payload?: Parameters<typeof bookToken>[1],
    ][] = [
      [
        "renders the booking form (never direct checkout) for a customisable listing",
        {},
      ],
      [
        "accepts an individually-bookable date for a customisable daily listing",
        {
          listingType: "daily",
          maximumDaysAfter: 60,
          minimumDaysBefore: 0,
        },
        {
          date: addDays(testDate(todayInTz("UTC")), 5),
          name: "Ada",
          value: 1000,
        },
      ],
    ];

    for (const [name, overrides, payload] of formScans) {
      it(name, async () => {
        // The visitor must choose a day count, so the form renders instead.
        assertStringIncludes(
          await expectScanFormOnly(
            await customisableListing(overrides),
            payload,
          ),
          'name="dayCount"',
        );
      });
    }

    it("renders the error page when the provider cannot create a session", async () => {
      const response = await scanWithCheckoutResult(await fixedListing(), null);
      expect(response.status).toBe(500);
      assertStringIncludes(
        await response.text(),
        "Failed to create payment session. Please try again.",
      );
    });

    it("returns a provider validation refusal with its HTTP 400 status", async () => {
      const refusal =
        "The payment processor rejected the phone number as invalid. Please correct it and try again.";
      const response = await scanWithCheckoutResult(await fixedListing(), {
        error: refusal,
      });
      expect(response.status).toBe(400);
      assertStringIncludes(await response.text(), refusal);
    });

    const fallThroughScans: readonly [
      name: string,
      payload: Parameters<typeof bookToken>[1],
    ][] = [
      // A missing name or value leaves the booking incomplete, so no signed
      // checkout starts and the form renders.
      [
        "falls through when name is missing even though value is set",
        { value: 1000 },
      ],
      [
        "falls through when value is missing even though name is set",
        { name: "Ada" },
      ],
    ];

    for (const [name, payload] of fallThroughScans) {
      it(name, async () => {
        await expectScanFormOnly(await fixedListing(), payload);
      });
    }

    it("falls through to the booking form when payments are off", async () => {
      const listing = await fixedListing();
      const response = await scanRequest(listing);
      expect(response.status).toBe(200);
      assertStringIncludes(await response.text(), `name="name"`);
    });

    it("falls through to the booking form for a signed zero value", async () => {
      const listing = await fixedListing();
      const html = await expectScanFormOnly(listing, {
        name: "Ada",
        value: 0,
      });
      assertStringIncludes(html, `name="name"`);
    });

    const expectScanRefused = async (
      listing: { slug: string },
      message: string,
      payload?: Parameters<typeof bookToken>[1],
    ): Promise<void> => {
      await scanWithStripe(
        listing,
        async ({ response, stripe }) => {
          expect(response.status).toBe(400);
          expect(stripe.calls()).toBe(0);
          expectIncludesAll(await response.text(), [
            message,
            `/ticket/${listing.slug}`,
          ]);
        },
        payload,
      );
    };

    it("refuses a closed listing before contacting the payment provider", async () => {
      const listing = await createTestListing({
        closesAt: "2020-01-01T00:00",
        fields: "",
        maxAttendees: 10,
        unitPrice: 500,
      });
      await expectScanRefused(listing, "This listing is closed.");
    });

    it("refuses a sold-out listing before contacting the payment provider", async () => {
      const listing = await createTestListing({
        fields: "",
        maxAttendees: 2,
        maxQuantity: 2,
        unitPrice: 500,
      });
      await createTestAttendee(listing.id, listing.slug, "First", "a@b.test");
      await expectScanRefused(listing, "Sold Out", {
        name: "Ada",
        quantity: 2,
        value: 500,
      });
    });

    it("refuses a multi-day daily listing when a later stay day is full", async () => {
      const listing = await createDailyTestListing({
        durationDays: 2,
        fields: "",
        maxAttendees: 1,
        unitPrice: 500,
      });
      const tomorrow = addDays(testDate(todayInTz(settings.timezone)), 1);
      const dayTwo = addDays(tomorrow, 1);
      await createTestAttendee(
        listing.id,
        listing.slug,
        "First",
        "a@b.test",
        1,
        "",
        { date: dayTwo },
      );
      await expectScanRefused(listing, "Sold Out", {
        date: tomorrow,
        name: "Ada",
        value: 500,
      });
    });

    it("daily listing with a bookable date skips straight to Stripe with the date set", async () => {
      const { path, tomorrow } = await qrTomorrowSetup("", 10, 1000);
      await withStripe(async (stripe) => {
        const response = await awaitTestRequest(path);
        expect(response.status).toBe(302);
        const intent = stripe.getCaptured()!;
        expect(intent.date).toBe(tomorrow);
        expect(intent.address).toBe("");
        expect(intent.email).toBe("");
        expect(intent.phone).toBe("");
        expect(intent.special_instructions).toBe("");
      });
    });

    it("skips straight to Stripe even when global terms are configured", async () => {
      const listing = await fixedListing();
      await settings.update.terms("# Test terms");
      try {
        await scanWithStripe(listing, async ({ response, stripe }) => {
          expectStripeRedirect(response, stripe);
        });
      } finally {
        await settings.update.terms("");
      }
    });
  });

  describe("read budget", () => {
    it("renders the QR booking form in three calls", async () => {
      const listing = await createTestListing({
        fields: "email",
        maxAttendees: 10,
        unitPrice: 500,
      });
      const path = qrBookPath(
        listing.slug,
        await bookToken(listing.slug, { name: "Ada", value: 500 }),
      );
      const read = async () => {
        const response = await awaitTestRequest(path);
        return response.text();
      };
      const { calls, result } = await measureWarmRequest(read, read);
      expect(calls).toBe(3);
      expectIncludesAll(await result, ['name="email"', "Ada"]);
    });
  });
});
