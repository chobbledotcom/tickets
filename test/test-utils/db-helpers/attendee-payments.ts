import { assert } from "@std/assert";
import { beforeEach } from "@std/testing/bdd";
import type {
  AttendeePii,
  CreateAttendeeResult,
  ListingBooking,
} from "#db/attendee-types.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import { updateAttendeePII } from "#db/attendees/update.ts";
import {
  type LogisticsAssignment,
  setLogisticsAssignments,
} from "#features/logistics/db.ts";
import type { TestListingOverrides } from "#test-utils/factories.ts";
import type { BookAttendeeOpts } from "#test-utils/internal.ts";
import type { Attendee, Listing, ListingWithCount } from "#types";
import { createTestAttendee } from "./attendees.ts";
import { createTestListing } from "./listings.ts";

/**
 * The attendee a booking made, or a stop right here.
 *
 * Every fixture that books somebody needs the same narrowing, and a booking
 * that failed is a broken fixture rather than a case under test — so it says
 * so by name instead of each caller inventing its own guard or asserting the
 * shape it hopes for.
 */
export const bookedAttendee = (result: CreateAttendeeResult): Attendee => {
  assert(
    result.success,
    `Failed to create the attendee: ${JSON.stringify(result)}`,
  );
  return result.attendees[0]!;
};

/** The editable contact fields from a loaded attendee. */
/* jscpd:ignore-start -- field-by-field PII record copy */
export const attendeePiiOf = (attendee: Attendee): AttendeePii => ({
  address: attendee.address,
  email: attendee.email,
  lat: attendee.lat,
  lng: attendee.lng,
  name: attendee.name,
  payment_id: attendee.payment_id,
  phone: attendee.phone,
  special_instructions: attendee.special_instructions,
  ticket_token: attendee.ticket_token,
});
/* jscpd:ignore-end */

/** Save the same contact details through the real attendee-edit write path. */
export const resaveAttendee = async (attendee: Attendee): Promise<void> => {
  await updateAttendeePII(attendee.id, attendeePiiOf(attendee));
};

/**
 * Create a paid attendee (a payment_id + booking) WITHOUT posting any ledger
 * sale — a booking that predates the transfers ledger. A refund of it finds no
 * clean order to reverse, so `recordAttendeeRefund` reports `posted:false`; use
 * this to drive the "provider refunded but the ledger couldn't record it" paths.
 */
export const createPaidAttendeeWithoutLedger = async (
  listingId: number,
  name: string,
  email: string,
  paymentId: string,
  pricePaid = 500,
  quantity = 1,
): Promise<Attendee> => {
  const result = await attendeesApi.createAttendeeAtomic({
    bookings: [{ listingId, pricePaid, quantity }],
    email,
    name,
    paymentId,
  });
  const attendee = bookedAttendee(result);
  await resaveAttendee(attendee);
  return attendee;
};

export const createPaidTestAttendee = async (
  ...args: Parameters<typeof createPaidAttendeeWithoutLedger>
): Promise<Attendee> => {
  const [listingId, , , , pricePaid = 500] = args;
  const attendee = await createPaidAttendeeWithoutLedger(...args);
  // A paid attendee recognises gross revenue: post the sale leg so the
  // ledger-projected listing income reflects it (the price_paid column alone no
  // longer feeds income). A free (pricePaid 0) attendee posts nothing.
  if (pricePaid > 0) {
    const { postListingSale } = await import("#test-utils/ledger.ts");
    await postListingSale({
      attendeeId: attendee.id,
      gross: pricePaid,
      listingId,
    });
  }
  return attendee;
};

export const bookAttendee = async (
  listing: Pick<Listing, "id">,
  opts: BookAttendeeOpts = {},
): Promise<CreateAttendeeResult> => {
  const booking: ListingBooking = {
    listingId: listing.id,
    ...Object.fromEntries(
      Object.entries({
        date: opts.date,
        durationDays: opts.durationDays,
        pricePaid: opts.pricePaid,
        quantity: opts.quantity,
      }).filter(([, value]) => value !== undefined),
    ),
  };
  const result = await attendeesApi.createAttendeeAtomic({
    bookings: [booking],
    email: opts.email ?? "x@example.com",
    name: opts.name ?? "X",
    ...(opts.phone !== undefined && { phone: opts.phone }),
    ...(opts.address !== undefined && { address: opts.address }),
    ...(opts.special_instructions !== undefined && {
      special_instructions: opts.special_instructions,
    }),
    ...(opts.paymentId !== undefined && { paymentId: opts.paymentId }),
  });
  // Mirror the live paid-checkout flow: a paid booking recognises gross revenue
  // with a ledger sale leg (which the per-row amount-paid projection reads), so a
  // bare price_paid no longer means anything on its own.
  if (result.success && opts.pricePaid && opts.pricePaid > 0) {
    const { postListingSale } = await import("#test-utils/ledger.ts");
    await postListingSale({
      attendeeId: result.attendees[0]!.id,
      gross: opts.pricePaid,
      listingId: listing.id,
    });
  }
  return result;
};

/** One attendee booked on a fresh listing, returned as its id. A payment-row
 *  suite names the contact details and gets the row identity it needs. */
export const bookedAttendeeId = async (
  booking: BookAttendeeOpts,
  maxAttendees = 50,
): Promise<number> =>
  bookedAttendee(
    await bookAttendee(await createTestListing({ maxAttendees }), booking),
  ).id;

/** Create a single-capacity listing and immediately book its one slot with a
 *  fixed "first@example.com" attendee — the disposable filler used by tests
 *  that then try to book (or refund) a second, over-capacity purchase. */
export const fillSoleCapacityListing = async (
  overrides: TestListingOverrides = {},
): Promise<ListingWithCount> => {
  const listing = await createTestListing({
    maxAttendees: 1,
    unitPrice: 1000,
    ...overrides,
  });
  await bookAttendee(listing, {
    email: "first@example.com",
    name: "First",
    paymentId: "pi_first",
  });
  return listing;
};

/** Create a listing (maxAttendees 100) + attendee ("Cust" / "c@example.com")
 *  and assign logistics agents to its single booking line. The `assignments`
 *  callback receives the listing ID so the caller can key the map correctly
 *  without having to create the listing itself first. Shared by the
 *  logistics-runsheet and server-logistics test suites. */
export const createListingWithAttendeeAndLogistics = async (
  assignments: (listingId: number) => Map<number, LogisticsAssignment>,
): Promise<{ attendeeId: number; listingId: number }> => {
  const listing = await createTestListing({ maxAttendees: 100 });
  const attendee = await createTestAttendee(
    listing.id,
    listing.slug,
    "Cust",
    "c@example.com",
  );
  await setLogisticsAssignments(attendee.id, false, assignments(listing.id));
  return { attendeeId: attendee.id, listingId: listing.id };
};

/** Register the standard processed-payments attenddee fixture: one listing +
 *  one attendee ("Test User" / "test@example.com") created in `beforeEach`,
 *  returning a holder whose `.attendeeId` is the current test's attendee id.
 *  Used by the locking and staleness test suites that share this exact setup. */
export const useProcessedPaymentsAttendee = (): { attendeeId: number } => {
  const holder = { attendeeId: 0 as number };
  beforeEach(async () => {
    const listing = await createTestListing();
    const attendee = await createTestAttendee(
      listing.id,
      listing.slug,
      "Test User",
      "test@example.com",
    );
    holder.attendeeId = attendee.id;
  });
  return holder;
};
