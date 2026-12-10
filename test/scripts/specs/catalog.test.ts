import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  collectFeaturePaths,
  parseSpecOwners,
  readSpecCatalog,
} from "#scripts/specs/catalog.ts";

const FEATURE_PATH = "specs/payments/capacity-after-payment.feature";

/* jscpd:ignore-start -- a list of strings, not code */
const EVERY_STORY_ID = [
  "access.changing-the-owners-password",
  "access.inviting-someone-to-help",
  "access.letting-another-system-in",
  "access.removing-a-persons-access",
  "access.setting-a-site-up",
  "access.what-a-scanner-can-do",
  "access.what-an-editor-can-do",
  "attendees.adding-a-customer",
  "attendees.applying-tax-to-a-booking",
  "attendees.asking-to-be-left-alone",
  "attendees.checking-in-from-the-attendee-list",
  "attendees.checking-people-in-at-the-door",
  "attendees.checking-people-in-at-the-group-door",
  "attendees.downloading-the-attendee-list",
  "attendees.editing-and-moving",
  "attendees.images-in-admin-notes",
  "attendees.merging-duplicate-bookings",
  "attendees.no-quantity-tickets",
  "attendees.removing-one-part-of-an-order",
  "attendees.sending-somebody-a-text",
  "attendees.the-record-kept-about-someone",
  "attendees.the-states-a-booking-can-be-in",
  "attendees.the-ticket-a-customer-holds",
  "attendees.unsent-notifications",
  "attendees.warnings-about-a-booking",
  "attendees.writing-to-the-people-who-booked",
  "bookings.a-refused-stop-selling-this-on-its-own",
  "bookings.add-ons-sold-on-their-own",
  "bookings.adding-a-booking-by-hand",
  "bookings.agreeing-to-the-terms-before-booking",
  "bookings.book-through-the-site",
  "bookings.booking-from-a-code-on-the-door",
  "bookings.booking-several-days",
  "bookings.booking-through-the-api",
  "bookings.changes-after-people-have-booked",
  "bookings.changing-how-long-a-stay-lasts",
  "bookings.day-limits-shared-across-listings",
  "bookings.keeping-what-a-customer-typed",
  "bookings.ordering-several-things-at-once",
  "bookings.pictures-on-the-ticket-page",
  "bookings.selling-things-as-one-bundle",
  "bookings.switching-a-listing-to-booked-by-the-day",
  "bookings.taking-a-holiday",
  "bookings.volunteer-sign-up",
  "bookings.when-booking-closes",
  "catalogue.a-listing-can-require-a-minimum-quantity",
  "catalogue.asking-buyers-a-question",
  "catalogue.choosing-a-bulk-action-for-a-group",
  "catalogue.copy-a-group-of-listings",
  "catalogue.describing-what-is-on-offer",
  "catalogue.each-listing-type-has-a-guide",
  "catalogue.narrowing-a-long-list-down",
  "catalogue.removing-a-listing-from-a-group",
  "catalogue.seeing-each-group-on-the-dashboard",
  "catalogue.taking-a-group-off-sale",
  "catalogue.the-list-a-visitor-reads",
  "pages.asking-the-host-for-help",
  "pages.hearing-from-a-visitor",
  "pages.keeping-a-page-off-the-menus",
  "pages.previewing-formatted-text",
  "pages.promote-chobble-tickets",
  "pages.reading-a-sites-support-message",
  "pages.telling-people-the-news",
  "pages.the-front-pages-of-the-site",
  "pages.the-menu-above-a-booking",
  "pages.the-site-footer",
  "pages.writing-the-pages-people-read",
  "payments.a-payment-with-no-callback",
  "payments.booking-with-a-discount-code",
  "payments.buying-a-subscription-ticket",
  "payments.cancelling-a-subscription",
  "payments.capacity-after-payment",
  "payments.checking-before-a-refund",
  "payments.correcting-the-books",
  "payments.ended-checkout-try-again",
  "payments.free-bookings",
  "payments.income-figures-explained",
  "payments.no-tax-on-ordinary-bookings",
  "payments.one-payment-many-listings",
  "payments.only-owners-refund",
  "payments.paying-a-deposit",
  "payments.paying-for-a-mixed-order",
  "payments.paying-more-than-the-asking-price",
  "payments.provider-choice",
  "payments.recovering-the-money-record",
  "payments.recurring-payments-reach-the-books",
  "payments.refunding-a-booking",
  "payments.refunding-everyone-at-once",
  "payments.refunding-from-two-windows",
  "payments.repeated-money-actions",
  "payments.resolving-uncertain-refunds",
  "payments.sealed-checkout-answers",
  "payments.seeing-who-subscribed",
  "payments.sending-a-booking-an-invoice",
  "payments.unreadable-payment-kept",
  "payments.vat-added-to-prices",
  "payments.vat-included-in-prices",
  "payments.waiting-for-a-refund",
  "payments.what-a-paid-booking-earned",
  "records.backup-and-restore",
  "records.keeping-only-what-is-needed",
  "records.warehouse-stock",
  "records.where-a-record-appears-elsewhere",
  "servicing.hold-and-cost",
  "servicing.the-work-coming-up",
  "settings.connecting-an-email-provider",
  "settings.showing-customer-reviews",
  "settings.tax-settings",
  "settings.turning-features-on-and-off",
  "settings.writing-the-emails-the-site-sends",
];
/* jscpd:ignore-end */

describe("Cucumber story catalog", () => {
  it("reads every story from the repository catalog", async () => {
    expect((await readSpecCatalog()).stories.map(({ id }) => id)).toEqual(
      EVERY_STORY_ID,
    );
  });

  it("reads one exact Feature", async () => {
    expect(
      (await readSpecCatalog([FEATURE_PATH])).stories.map(({ id }) => id),
    ).toEqual(["payments.capacity-after-payment"]);
  });

  it("sorts and removes duplicate Feature paths", async () => {
    const paths = await collectFeaturePaths([FEATURE_PATH, FEATURE_PATH]);
    expect(paths).toHaveLength(1);
    const path = paths[0];
    if (path === undefined) throw new Error("Expected one Feature path");
    expect(path.endsWith(FEATURE_PATH)).toBe(true);
  });

  it("rejects a requested path with no Features", async () => {
    expect(await collectFeaturePaths(["specs/owners.json"])).toEqual([]);
    await expect(readSpecCatalog(["specs/owners.json"])).rejects.toThrow(
      "No Cucumber Feature files found",
    );
  });

  it("validates the owner registry at its JSON boundary", () => {
    expect(parseSpecOwners({ owners: ["payments"] })).toEqual(["payments"]);
    for (const invalid of [
      {},
      { owners: [] },
      { owners: [""] },
      { owners: ["payments", "payments"] },
      { owners: ["   "] },
      { extra: true, owners: ["payments"] },
      null,
    ]) {
      expect(() => parseSpecOwners(invalid)).toThrow();
    }
  });
});
