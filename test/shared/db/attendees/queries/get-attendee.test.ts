import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getAttendeePiiBlobsForListings } from "#db/attendees/pii.ts";
import {
  attendeeLinksPart,
  attendeesByIdsPart,
  getAttendeeBookingRowsRaw,
  getAttendeeOrNull,
  getFirstBooking,
  hasPaidLine,
} from "#db/attendees/queries.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookTestAttendeeId } from "#test-utils/db-helpers/attendee-atomic-create.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createListingPair } from "#test-utils/db-helpers/listing-pair.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { postListingSale } from "#test-utils/ledger.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

describeWithEnv("db > attendees > getAttendeeOrNull", { db: true }, () => {
  it("returns null for missing attendee", async () => {
    const privateKey = await getTestPrivateKey();
    const attendee = await getAttendeeOrNull(999, privateKey);
    expect(attendee).toBeNull();
  });

  it("returns attendee by id", async () => {
    const listing = await createTestListing({
      maxAttendees: 50,
      thankYouUrl: "https://example.com",
    });
    const created = await createTestAttendee(
      listing.id,
      listing.slug,
      "John Doe",
      "john@example.com",
    );
    const privateKey = await getTestPrivateKey();
    const fetched = await getAttendeeOrNull(created.id, privateKey);

    expect(fetched).not.toBeNull();
    expect(fetched?.name).toBe("John Doe");
  });
});

describeWithEnv("db > attendees > raw lookups", { db: true }, () => {
  it("returns no rows for no ids and the requested row for one id", async () => {
    const listing = await createTestListing();
    const attendeeId = await bookTestAttendeeId(
      [{ listingId: listing.id, quantity: 1 }],
      "By Ids",
    );

    expect(await readTestPart(attendeesByIdsPart([]))).toEqual([]);
    const rows = await readTestPart(attendeesByIdsPart([attendeeId]));
    expect(rows.length).toBe(1);
    expect(rows[0]!.id).toBe(attendeeId);
  });

  it("getFirstBooking reports a one-ticket line as active and a ghost as not", async () => {
    const listing = await createTestListing({ maxAttendees: 10 });
    const attendeeId = await bookTestAttendeeId(
      [{ listingId: listing.id, quantity: 1 }],
      "First Booking",
    );
    expect(await getFirstBooking(attendeeId)).toEqual({
      active: true,
      listingId: listing.id,
    });

    const ghostId = await bookTestAttendeeId(
      [{ listingId: listing.id, quantity: 0 }],
      "First Ghost",
    );
    // No real line remains, so the first booking is the placeholder: inactive.
    expect(await getFirstBooking(ghostId)).toEqual({
      active: false,
      listingId: listing.id,
    });
    expect(await getFirstBooking(999_999)).toBeNull();
  });

  it("hasPaidLine reads the ledger sale stamped on the row", async () => {
    const [listing, other] = await createListingPair({ maxAttendees: 10 });
    const attendeeId = await bookTestAttendeeId(
      [{ listingId: listing.id, quantity: 1 }],
      "Paid Line",
    );
    await postListingSale({
      attendeeId,
      gross: 500,
      listingId: listing.id,
    });

    expect(await hasPaidLine(attendeeId, [listing.id])).toBe(true);
    expect(await hasPaidLine(attendeeId, [other.id])).toBe(false);
  });

  it("getAttendeeBookingRowsRaw keeps real lines and drops ghost lines", async () => {
    const [listing, ghostListing] = await createListingPair({
      maxAttendees: 10,
    });
    const attendeeId = await bookTestAttendeeId(
      [
        { listingId: listing.id, pricePaid: 500, quantity: 1 },
        { listingId: ghostListing.id, quantity: 0 },
      ],
      "Package Rows",
    );

    const rows = await getAttendeeBookingRowsRaw(attendeeId);

    expect(rows.length).toBe(1);
    expect(rows[0]!.listing_id).toBe(listing.id);
  });

  it("getAttendeePiiBlobsForListings answers blobs for a listing and nothing for none", async () => {
    const listing = await createTestListing();
    await createTestAttendee(
      listing.id,
      listing.slug,
      "Pii Blobs",
      "pii-blobs@example.com",
    );

    expect(await getAttendeePiiBlobsForListings([])).toEqual([]);
    const blobs = await getAttendeePiiBlobsForListings([listing.id]);
    expect(blobs.length).toBe(1);
  });

  it("links the name and kind of each attendee that still exists", async () => {
    const listing = await createTestListing();
    const created = await createTestAttendee(
      listing.id,
      listing.slug,
      "Kind Lookup",
      "kind-lookup@example.com",
    );

    const links = await readTestPart(
      attendeeLinksPart([created.id, created.id + 1], getTestPrivateKey),
    );
    expect(links).toEqual({
      kinds: new Map([[created.id, "attendee"]]),
      names: new Map([[created.id, "Kind Lookup"]]),
    });
  });
});
