/**
 * Webhook notification module
 * Sends consolidated registration data to configured webhook URLs
 */

import {
  effectivePrice,
  NO_CUSTOM_PRICES,
  packageMemberPriceRule,
} from "#booking/price-tree.ts";
import { logActivity } from "#db/activity-log.ts";
import type { WebhookBookingSource } from "#db/contact-tokens.ts";
import { settingsRead } from "#db/settings/read.ts";
import { getBuiltSiteByRenewalTokenIndex } from "#features/built-sites/db.ts";
import { sumOf } from "#fp";
import { bookedSpanDays } from "#shared/dates/index.ts";
import type { EmailEntry } from "#shared/email/index.ts";
import { ErrorCode, logError } from "#shared/logger/index.ts";
import { nowIso } from "#shared/now.ts";
import { sendNtfyError } from "#shared/ntfy.ts";
import type { RegistrationPackagePricing } from "#shared/registration-package-facts.ts";
import { isQualifyingTierListing } from "#shared/renewal/tier.ts";
import { firstOf } from "#shared/required-value.ts";
import {
  addMonthsToRenewalDeadline,
  syncReadOnlyFrom,
} from "#shared/site/renewal.ts";
import { buildTicketUrl } from "#shared/tickets/url.ts";
import { type ContactInfo, isPaidListing, type ListingWithCount } from "#types";

/**
 * Single ticket in the webhook payload
 *
 * @unread-fields external-output: sendWebhook serialises each ticket inside
 * WebhookPayload.tickets for the operator's external integration.
 */
export type WebhookTicket = {
  listing_name: string;
  listing_slug: string;
  unit_price: number;
  quantity: number;
  date: string | null;
  ticket_token: string;
};

/**
 * Consolidated payload sent to webhook endpoints
 *
 * @unread-fields external-output: sendWebhook serialises the payload into the
 * registration POST body for the operator's external integration.
 */
export type WebhookPayload = ContactInfo & {
  notification_type: "registration.completed";
  /** How the booking was made. "public" is a booking the person made online
   * (checkout, reservation, or API). "admin" is a booking an admin added by
   * hand. "unknown" means no stored contact history holds the answer. */
  source: WebhookBookingSource;
  price_paid: number | null;
  /** Outstanding order balance still owed, in minor units. Zero when fully
   * paid. Positive when booked without collecting payment (for example, with
   * no payment provider), so integrations see the amount to collect. */
  amount_owed: number;
  currency: string;
  payment_id: string | null;
  ticket_url: string;
  tickets: WebhookTicket[];
  timestamp: string;
  business_email: string;
};

/** Listing data needed for webhook notifications */
export type WebhookListing = Pick<
  ListingWithCount,
  | "attendeeCount"
  | "canPayMore"
  | "customisableDays"
  | "dayPrices"
  | "durationDays"
  | "id"
  | "maxAttendees"
  | "monthsPerUnit"
  | "name"
  | "slug"
  | "unitPrice"
  | "webhookUrl"
>;

/** Attendee data needed for webhook notifications */
export type WebhookAttendee = ContactInfo & {
  id: number;
  quantity: number;
  payment_id: string;
  price_paid: string;
  /** Order-level outstanding balance in minor units, or 0 when fully paid.
   * Shared across every booking on the order (it is an attendee-level figure). */
  remaining_balance: number;
  ticket_token: string;
  date: string | null;
  /** Exclusive end of the booked range (YYYY-MM-DD), or null for date-less
   * bookings. Used to render the true span of multi-day/customisable bookings. */
  end_date: string | null;
  /** The package group this booking belongs to (0 = not a package). Lets the
   * confirmation email group the order's lines under the package by this
   * persisted id rather than membership equality. */
  package_group_id: number;
  /** Whether this booking row's payment was refunded. A refunded plan row
   * buys no site and no months. */
  refunded: boolean;
};

/** Registration entry: listing + attendee pair */
export type RegistrationEntry = {
  listing: WebhookListing;
  attendee: WebhookAttendee;
};

type PackagePricingByGroup = ReadonlyMap<number, RegistrationPackagePricing>;

/** The full per-unit price for a booking line, computed via
 * {@link packageMemberPriceRule} and {@link effectivePrice} over the stored
 * booked span. This is NOT the collected amount: a discounted, deposit, or
 * provider-less order pays less now, so dividing paid-now under-reports it. A
 * package member uses its flat override (base `unit_price` is 0), else its
 * per-day override. Any other customisable line uses the listing's day price
 * for the booked span. Everything else reports the listing's base price. */
const ticketUnitPrice = (
  entry: RegistrationEntry,
  pricingByGroup: PackagePricingByGroup,
): number => {
  const { listing, attendee } = entry;
  const groupPricing =
    attendee.package_group_id > 0
      ? pricingByGroup.get(attendee.package_group_id)
      : undefined;
  const rule = packageMemberPriceRule(
    groupPricing?.priceMap.get(listing.id),
    groupPricing?.dayPriceMap.get(listing.id),
    listing.customisableDays,
  );
  return effectivePrice(
    rule,
    listing,
    NO_CUSTOM_PRICES,
    bookedSpanDays(attendee.date, attendee.end_date),
  );
};

/**
 * Build a consolidated webhook payload from registration entries. `source` is
 * required: a new booking path states its stored source, and a re-send of a
 * booking with no contact history states "unknown".
 */
export const buildWebhookPayload = (
  entries: RegistrationEntry[],
  currency: string,
  source: WebhookBookingSource,
  pricingByGroup: PackagePricingByGroup = new Map(),
): WebhookPayload => {
  const [first] = firstOf(
    entries,
    "Webhook payload requires at least one entry",
  );
  const totalPricePaid = sumOf((e: RegistrationEntry) =>
    Number.parseInt(e.attendee.price_paid, 10),
  )(entries);

  // A package member's base listing is free (the charge is the package
  // override), so using `isPaidListing` alone will report `price_paid: null`
  // for an order that charged the buyer. Treat any positive amount actually
  // paid as paid so integrations do not under-count package revenue.
  const isPaidOrder =
    entries.some(({ listing }) => isPaidListing(listing)) || totalPricePaid > 0;
  return {
    address: first.attendee.address,
    // Order-level balance — the same on every entry, so read it from the first
    // rather than summing (summing multiplies it per booking line).
    amount_owed: first.attendee.remaining_balance,
    business_email: settingsRead.businessEmail,
    currency,
    email: first.attendee.email,
    name: first.attendee.name,
    notification_type: "registration.completed",
    payment_id: first.attendee.payment_id || null,
    phone: first.attendee.phone,
    price_paid: isPaidOrder ? totalPricePaid : null,
    source,
    special_instructions: first.attendee.special_instructions,
    ticket_url: buildTicketUrl(entries),
    tickets: entries.map((entry) => ({
      date: entry.attendee.date,
      listing_name: entry.listing.name,
      listing_slug: entry.listing.slug,
      quantity: entry.attendee.quantity,
      ticket_token: entry.attendee.ticket_token,
      unit_price: ticketUnitPrice(entry, pricingByGroup),
    })),
    timestamp: nowIso(),
  };
};

/**
 * Apply renewal deadline bumps for a completed payment.
 * If siteTokenIndex is present, look up the built site and bump its READ_ONLY_FROM.
 *
 * The index is the HMAC of the plain renewal token. Free reservations compute
 * it from `ctx.siteToken`. Paid checkouts read it back from session metadata
 * (where the provider only ever sees the hashed form).
 */
export const applyRenewalsForEntries = async (
  entries: EmailEntry[],
  siteTokenIndex: string | undefined,
): Promise<void> => {
  if (!siteTokenIndex) return;

  const invalidEntry = entries.find(
    ({ listing }) => !isQualifyingTierListing(listing),
  );
  if (invalidEntry) {
    logError({
      code: ErrorCode.DATA_INVALID,
      detail: `Renewal rejected: listing ${invalidEntry.listing.id} is not an active hidden purchase-only renewal tier`,
      listingId: invalidEntry.listing.id,
    });
    return;
  }

  const site = await getBuiltSiteByRenewalTokenIndex(siteTokenIndex);
  if (!site) {
    logError({
      code: ErrorCode.DATA_INVALID,
      detail: `Renewal site not found for token index ${siteTokenIndex.slice(
        0,
        8,
      )}...`,
    });
    return;
  }

  const renewalEntries = entries
    .map((entry) => ({
      entry,
      months: entry.attendee.quantity * entry.listing.monthsPerUnit,
    }))
    .filter(({ months }) => months > 0);
  const totalMonths = sumOf((r: { months: number }) => r.months)(
    renewalEntries,
  );

  const result = await syncReadOnlyFrom(
    site,
    addMonthsToRenewalDeadline(site, totalMonths),
  );
  if (result.ok) {
    const [firstRenewal] = firstOf(
      renewalEntries,
      "Renewal requires at least one qualifying entry",
    );
    await logActivity(
      `Renewal of '${site.name}' for ${totalMonths} month(s)`,
      firstRenewal.entry.listing.id,
    );
  } else {
    logError({
      code: ErrorCode.CDN_REQUEST,
      detail: `Failed to push READ_ONLY_FROM for renewal of '${site.name}': ${result.error}`,
    });
    sendNtfyError("CDN_REQUEST");
  }
};
