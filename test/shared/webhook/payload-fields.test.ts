/**
 * Every field the registration payload reports, from the buyer's details to the
 * price of each line.
 */

import { expect } from "@std/expect";
import { beforeEach, it as test } from "@std/testing/bdd";
import { resetEffectiveDomain } from "#shared/config.ts";
import type { RegistrationPackagePricing } from "#shared/registration-package-facts.ts";
import {
  buildWebhookPayload,
  type RegistrationEntry,
} from "#shared/webhook.ts";
import { defaultEntries } from "#test/shared/webhook/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  makeTestAttendee,
  makeTestEntry,
  makeTestListing,
} from "#test-utils/factories.ts";
import type { EmailEntry } from "#test-utils/internal.ts";

/** Assert each field a record reports, so a record's whole report reads as one
 *  table. */
const expectFields = <T extends object>(
  subject: T,
  fields: Partial<Record<keyof T, unknown>>,
): void => {
  for (const field of Object.keys(fields) as (keyof T)[]) {
    expect(subject[field]).toBe(fields[field]);
  }
};

describeWithEnv("buildWebhookPayload", { db: true }, () => {
  const packagePricing = (
    prices: ReadonlyMap<number, number> = new Map(),
    dayPriceMap: ReadonlyMap<number, ReadonlyMap<number, number>> = new Map(),
  ): RegistrationPackagePricing => ({
    dayPriceMap,
    memberIds: new Set(),
    priceMap: prices,
    quantityMap: new Map(),
  });

  beforeEach(async () => {
    resetEffectiveDomain();
    const { settings: s } = await import("#db/settings.ts");
    s.invalidateCache();
  });

  test("builds payload for a single free listing", async () => {
    const payload = await buildWebhookPayload(
      defaultEntries(),
      "GBP",
      "public",
    );

    expectFields(payload, {
      business_email: "",
      currency: "GBP",
      email: "jane@example.com",
      name: "Jane Doe",
      notification_type: "registration.completed",
      payment_id: null,
      phone: "555-1234",
      price_paid: null,
      source: "public",
      ticket_url: "https://localhost/t/AABB001122",
    });
    expect(payload.tickets).toHaveLength(1);
    expectFields(payload.tickets[0]!, {
      date: null,
      listing_name: "Test Listing",
      listing_slug: "test-listing",
      quantity: 1,
      ticket_token: "AABB001122",
      unit_price: 0,
    });
    expect(payload.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
  });

  test("builds payload for a single paid listing with price_paid on attendee", async () => {
    const entries = [
      makeTestEntry(
        { unitPrice: 500 },
        { payment_id: "pi_abc123", price_paid: "1000", quantity: 2 },
      ),
    ];

    const payload = await buildWebhookPayload(entries, "USD", "public");

    expect(payload.price_paid).toBe(1000);
    expect(payload.payment_id).toBe("pi_abc123");
    expect(payload.currency).toBe("USD");
    expect(payload.tickets[0]!.unit_price).toBe(500);
    expect(payload.tickets[0]!.quantity).toBe(2);
    // Fully paid, so nothing is owed.
    expect(payload.amount_owed).toBe(0);
  });

  test("reports the package override as unit_price, not the amount paid now", async () => {
    // A package member's base listing is free (unit_price 0); its real worth is
    // the package override. Even when the buyer paid less now (a deposit /
    // discount / provider-less order), the webhook reports the full override
    // per unit, not the paid-now amount divided by quantity.
    const entries = [
      makeTestEntry(
        { id: 42, unitPrice: 0 },
        {
          package_group_id: 7,
          payment_id: "pi_pkg",
          price_paid: "3000",
          quantity: 6,
        },
      ),
    ];
    const overrides = new Map([[7, packagePricing(new Map([[42, 900]]))]]);

    const payload = buildWebhookPayload(entries, "GBP", "public", overrides);

    // The order reports what was actually paid.
    expect(payload.price_paid).toBe(3000);
    // The per-unit price is the full override (900), not 3000 / 6 = 500.
    expect(payload.tickets[0]!.unit_price).toBe(900);
  });

  /** The payload for entries whose package group 7 carries NO overrides. */
  const payloadWithEmptyOverrides = (entries: EmailEntry[]) =>
    buildWebhookPayload(
      entries,
      "GBP",
      "public",
      new Map([[7, packagePricing()]]),
    );

  test("falls back to the base price for a package member with no override", async () => {
    const entries = [
      makeTestEntry(
        { id: 43, unitPrice: 1200 },
        { package_group_id: 7, price_paid: "1200", quantity: 1 },
      ),
    ];
    // No override row for listing 43 → report the listing's base price.
    const payload = payloadWithEmptyOverrides(entries);
    expect(payload.tickets[0]!.unit_price).toBe(1200);
  });

  /** A 2-night (1–3 Aug) booking of one package-group-7 member, the span the
   * per-day pricing tests derive their day count from. */
  const twoNightPackageEntries = (
    listing: Parameters<typeof makeTestEntry>[0],
    pricePaid: string,
  ) => [
    makeTestEntry(listing, {
      date: "2026-08-01",
      end_date: "2026-08-03",
      package_group_id: 7,
      price_paid: pricePaid,
      quantity: 1,
    }),
  ];

  test("reports a customisable member's per-day package override for the booked span", async () => {
    // A 2-night booking of a customisable package member priced only by its
    // per-day override: the payload's unit_price is that override, derived
    // from the stored [start, end) range — never the base listing price.
    const entries = twoNightPackageEntries(
      { customisableDays: true, id: 44, unitPrice: 0 },
      "1500",
    );
    const payload = buildWebhookPayload(
      entries,
      "GBP",
      "public",
      new Map([
        [7, packagePricing(new Map(), new Map([[44, new Map([[2, 1500]])]]))],
      ]),
    );
    expect(payload.tickets[0]!.unit_price).toBe(1500);
  });

  test("reports a customisable member's OWN day price when the package has no override", async () => {
    // Regression: the member is priced by its own entered day prices (no flat
    // or per-day package override exists), so the payload must report the
    // 2-day price the checkout actually charged — never the base unit_price.
    const entries = twoNightPackageEntries(
      {
        customisableDays: true,
        dayPrices: { 2: 3000 },
        durationDays: 2,
        id: 45,
        unitPrice: 0,
      },
      "3000",
    );
    const payload = payloadWithEmptyOverrides(entries);
    expect(payload.tickets[0]!.unit_price).toBe(3000);
  });

  test("reports a standalone customisable booking's day price for the booked span", async () => {
    // A non-package customisable line is charged its entered day price, so the
    // payload reports that span price — the same evaluation checkout used —
    // rather than the flat unit_price.
    const entries = [
      makeTestEntry(
        {
          customisableDays: true,
          dayPrices: { 1: 500, 2: 1500 },
          durationDays: 2,
          id: 46,
          unitPrice: 500,
        },
        {
          date: "2026-08-01",
          end_date: "2026-08-03",
          price_paid: "1500",
          quantity: 1,
        },
      ),
    ];
    const payload = await buildWebhookPayload(entries, "GBP", "public");
    expect(payload.tickets[0]!.unit_price).toBe(1500);
  });

  test("reports the order's outstanding balance as amount_owed", async () => {
    // A provider-less paid booking: nothing collected (price_paid 0), the full
    // value owed. remaining_balance is order-level, so a multi-listing order
    // reports it once — not summed across the booking lines.
    const entries = [
      makeTestEntry(
        { id: 1, name: "Listing A", slug: "listing-a", unitPrice: 1000 },
        { price_paid: "0", remaining_balance: 3000, ticket_token: "AA00BB" },
      ),
      makeTestEntry(
        { id: 2, name: "Listing B", slug: "listing-b", unitPrice: 2000 },
        { price_paid: "0", remaining_balance: 3000, ticket_token: "CC11DD" },
      ),
    ];

    const payload = await buildWebhookPayload(entries, "GBP", "public");

    expect(payload.price_paid).toBe(0);
    expect(payload.amount_owed).toBe(3000);
  });

  test("builds payload for multi-listing entries", async () => {
    const entries = [
      makeTestEntry(
        { id: 1, name: "Listing A", slug: "listing-a", unitPrice: 300 },
        {
          payment_id: "pi_multi",
          price_paid: "300",
          ticket_token: "AA00BB11CC",
        },
      ),
      makeTestEntry(
        { id: 2, name: "Listing B", slug: "listing-b", unitPrice: 700 },
        {
          payment_id: "pi_multi",
          price_paid: "1400",
          quantity: 2,
          ticket_token: "DD22EE33FF",
        },
      ),
    ];

    const payload = await buildWebhookPayload(entries, "EUR", "public");

    expectFields(payload, {
      name: "Jane Doe",
      payment_id: "pi_multi",
      price_paid: 1700,
      ticket_url: "https://localhost/t/AA00BB11CC+DD22EE33FF",
    });
    expect(payload.tickets).toHaveLength(2);
    expectFields(payload.tickets[0]!, {
      listing_name: "Listing A",
      ticket_token: "AA00BB11CC",
      unit_price: 300,
    });
    expectFields(payload.tickets[1]!, {
      listing_name: "Listing B",
      quantity: 2,
      ticket_token: "DD22EE33FF",
      unit_price: 700,
    });
  });

  test("includes price_paid for free can_pay_more listing where attendee paid", async () => {
    const entries: RegistrationEntry[] = [
      {
        attendee: makeTestAttendee({
          payment_id: "pi_donate",
          price_paid: "500",
        }),
        listing: makeTestListing({ canPayMore: true, unitPrice: 0 }),
      },
    ];

    const payload = await buildWebhookPayload(entries, "GBP", "public");

    expect(payload.price_paid).toBe(500);
    expect(payload.payment_id).toBe("pi_donate");
  });

  test("includes date in ticket when attendee has a date", async () => {
    const payload = await buildWebhookPayload(
      [makeTestEntry({}, { date: "2025-07-15" })],
      "GBP",
      "public",
    );

    expect(payload.tickets[0]!.date).toBe("2025-07-15");
  });

  test("includes mixed dates for multi-listing with daily and standard listings", async () => {
    const entries = [
      makeTestEntry(
        { id: 1, name: "Daily Listing", slug: "daily-listing" },
        { date: "2025-07-15", ticket_token: "AA00BB11CC" },
      ),
      makeTestEntry(
        { id: 2, name: "Standard Listing", slug: "standard-listing" },
        { date: null, ticket_token: "DD22EE33FF" },
      ),
    ];

    const payload = await buildWebhookPayload(entries, "GBP", "public");

    expect(payload.tickets[0]!.date).toBe("2025-07-15");
    expect(payload.tickets[1]!.date).toBeNull();
  });

  test("returns 0 price_paid when attendee has no price_paid on paid listing", async () => {
    const payload = await buildWebhookPayload(
      [makeTestEntry({ unitPrice: 500 }, { quantity: 3 })],
      "GBP",
      "public",
    );

    expect(payload.price_paid).toBe(0);
  });

  test("includes business_email when set", async () => {
    const { updateBusinessEmail } = await import(
      "#db/settings/business-email.ts"
    );
    await updateBusinessEmail("contact@example.com");

    const payload = await buildWebhookPayload(
      defaultEntries(),
      "GBP",
      "public",
    );

    expect(payload.business_email).toBe("contact@example.com");
  });

  test("includes empty business_email when not set", async () => {
    const payload = await buildWebhookPayload(
      defaultEntries(),
      "GBP",
      "public",
    );

    expect(payload.business_email).toBe("");
  });
});
