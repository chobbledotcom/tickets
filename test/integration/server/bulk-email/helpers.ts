import { encryptWithOwnerKey } from "#crypto/hybrid.ts";
import { records } from "#db/record-table.ts";
import { settings } from "#db/settings.ts";
import {
  type BulkEmailDraft,
  serializeDraft,
} from "#features/bulk-email/domain.ts";
import {
  createDailyTestAttendee,
  createTestAttendeeDirect,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withTestSession } from "#test-utils/session.ts";

/** Configure the owner's own (bulk-capable) email provider. */
export const useResend = () =>
  settings.setForTest({
    email_api_key: "re_key",
    email_from_address: "tickets@example.com",
    email_provider: "resend",
  });

export const seedSingleAttendeeListing = async () => {
  const listing = await createTestListing({ maxAttendees: 50, name: "Solo" });
  await createTestAttendeeDirect(listing.id, "Alice", "alice@example.com");
  return listing;
};

/** A daily listing with one booking on 2 March 2026 and nothing on any other
 * day, for the listing-day target's reachable and 404 cases. */
export const seedDailyListingBookedOnOneDay = async () => {
  const { listing } = await createDailyTestAttendee(
    "Rachel",
    "rachel@example.com",
    "2026-03-02",
    { maxAttendees: 50, name: "Term" },
  );
  return listing;
};

export const seedListingWithAttendees = async () => {
  const listing = await createTestListing({ maxAttendees: 50, name: "Gig" });
  await createTestAttendeeDirect(listing.id, "Alice", "alice@example.com");
  await createTestAttendeeDirect(listing.id, "Bob", "bob@example.com");
  return listing;
};

/**
 * Seed a stored draft the way production does: encrypted with the owner's
 * public key so the route's keypair-based decrypt can read it back.
 */
export const seedDraft = async (draft: BulkEmailDraft) =>
  settings.setForTest({
    bulk_email_draft: await encryptWithOwnerKey(
      serializeDraft(draft),
      settings.publicKey,
    ),
  });

/** Seed a saved template. The codec seals it with the owner key, as a save
 * stores it. */
export const seedTemplate = (subject: string, body: string) =>
  withTestSession(
    async () => (await records.email_templates.insert({ body, subject })).id,
  );
