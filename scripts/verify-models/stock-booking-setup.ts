/** Shared fixture setup and patched trail model builder for stock-booking models. */

import { hmacHash } from "#crypto/hashing.ts";
import { generateKeyPair } from "#crypto/hybrid.ts";
import { createListing } from "#db/listings/records.ts";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { addItem, addLocation } from "#scripts/verify-models/stock-fixtures.ts";
import { installPublicKey } from "#scripts/verify-models/subscriptions/environment.ts";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import { requireValue } from "#shared/required-value.ts";
import { createAttendeeOrThrow } from "#test-utils/db-helpers/attendee-atomic-create.ts";
import { testListingInput } from "#test-utils/factories.ts";

/** Generate and install a fresh RSA keypair for one isolated model DB. */
export const installModelOwnerKey = async (): Promise<string> => {
  const { privateKey, publicKey } = await generateKeyPair();
  await installPublicKey(publicKey);
  return privateKey;
};

/** Seed a site, a serialized unit `TENT-01`, and one daily hire listing. */
export const seedDailyStockRoom = async (spec: {
  readonly customisableDays: boolean;
  readonly durationDays: number;
  readonly name: string;
  readonly slug: string;
}) => {
  const home = await addLocation("SITE", "");
  const unit = await addItem("TENT-01", home.id);
  const listing = await createListing({
    ...testListingInput({
      bookableDays: [...VALID_DAY_NAMES],
      customisableDays: spec.customisableDays,
      durationDays: spec.durationDays,
      listingType: "daily",
      maxAttendees: 10,
      name: spec.name,
    }),
    slug: spec.slug,
    slugIndex: await hmacHash(spec.slug),
  });
  return { homeId: home.id, listingId: listing.id, unitId: unit.id };
};

/** Book one admin daily slot and return both attendee and booking-line ids. */
export const bookDailySlot = async (
  listingId: number,
  spec: {
    readonly date: string;
    readonly durationDays: number;
    readonly name: string;
  },
): Promise<{ readonly attendeeId: number; readonly bookingId: number }> => {
  const attendee = await createAttendeeOrThrow({
    allowOverbook: true,
    bookings: [
      {
        date: spec.date,
        durationDays: spec.durationDays,
        listingId,
        quantity: 1,
      },
    ],
    email: `${spec.name}@example.test`,
    name: spec.name,
    source: "admin",
  });
  const [rows] = await readBatchPrimary([
    from(tables.listing_attendees)
      .where({ attendeeId: attendee.id })
      .pick("id"),
  ]);
  return {
    attendeeId: attendee.id,
    bookingId: requireValue(rows[0], "Missing booking row").id,
  };
};
