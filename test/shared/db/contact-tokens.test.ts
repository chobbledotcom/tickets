import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { execute, queryOne } from "#db/client.ts";
import {
  forgetContact,
  getContactRecord,
  hashEmail,
  hashPhone,
  recordContacts,
} from "#db/contact-preferences.ts";
import {
  storedBookingSource,
  syncAttendeeContactTokens,
} from "#db/contact-tokens.ts";
import { sql } from "#db/sql.ts";
import {
  readBookingTokens,
  seedOrderActivity,
} from "#test-utils/contact-tokens.ts";
import {
  type Contact,
  type ContactCounts,
  emailOnly,
  type OrderActivityCase,
  orderActivityCases,
  type Source,
  type SyncCase,
  syncCases,
  type Token,
} from "#test-utils/db/contact-token-cases.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  bookTestAttendee,
  createTestAttendeeDirect,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withTestSession } from "#test-utils/session.ts";

/** The hash of the channel a contact names: the email when it has one. */
const contactHash = async ({ email, phone }: Contact): Promise<string> =>
  email === "" ? await hashPhone(phone) : await hashEmail(email);

/** Record one order-activity line on a contact row. */
const recordLine = (
  contact: Contact,
  source: Source,
  token: string,
): Promise<void> =>
  seedOrderActivity(contact.email, contact.phone, source, token);

/** Store one token line nothing can decrypt, so a test can tell which lines a
 *  call actually reads. */
const storeUnreadableLine = async (hash: string): Promise<void> => {
  await execute(
    sql`INSERT INTO contact_preferences (contact_hash, last_activity, attendee_tokens_blob) VALUES (${hash}, ${1}, ${"not-an-owner-key-token\n"})`,
  );
};

const syncToken = (
  ticketToken: string,
  before: Contact,
  after: Contact,
  hasBooking = true,
  firstRealBooking = false,
): Promise<void> =>
  withTestSession(() =>
    syncAttendeeContactTokens({
      after,
      before,
      firstRealBooking,
      hasBooking,
      source: "admin",
      ticketToken,
    }),
  );

/** The tokens a contact row holds, as the stored order. */
const readContact = async (contact: Contact): Promise<Token[]> =>
  readBookingTokens(await contactHash(contact));

const tokenBlobFor = async (hash: string): Promise<string> =>
  (
    await queryOne<{ attendee_tokens_blob: string }>(
      sql`SELECT attendee_tokens_blob FROM contact_preferences WHERE contact_hash = ${hash}`,
    )
  )?.attendee_tokens_blob ?? "";

const firstMarkerFrom = (blob: string): string =>
  blob.split("\n")[0]!.split("\t")[0]!;

/** Assert the booking counts one contact row holds. */
const expectCounts = async ({
  admin,
  contact,
  public: publicCount,
}: ContactCounts): Promise<void> => {
  const record = await withTestSession(async () =>
    getContactRecord(await contactHash(contact)),
  );
  expect(record.publicBookingCount).toBe(publicCount);
  expect(record.adminBookingCount).toBe(admin);
};

describeWithEnv("storedBookingSource", { db: true }, () => {
  it("reads the source the booking stored", async () => {
    await seedOrderActivity(
      "sourced@example.com",
      "07700 900001",
      "public",
      "PUBTOKEN1",
    );
    await seedOrderActivity("walkin@example.com", "", "admin", "ADMTOKEN1");

    expect(
      await withTestSession(() =>
        storedBookingSource("sourced@example.com", "07700 900001", "PUBTOKEN1"),
      ),
    ).toBe("public");
    expect(
      await withTestSession(() =>
        storedBookingSource("walkin@example.com", "", "ADMTOKEN1"),
      ),
    ).toBe("admin");
  });

  it("reads a phone-only contact", async () => {
    await seedOrderActivity("", "07700 900002", "admin", "PHONETOKEN1");

    expect(
      await withTestSession(() =>
        storedBookingSource("", "07700 900002", "PHONETOKEN1"),
      ),
    ).toBe("admin");
  });

  it("answers null when no contact holds the token", async () => {
    await seedOrderActivity("gone@example.com", "", "public", "GONETOKEN1");

    // The contact's other tokens answer nothing for a different booking.
    expect(
      await withTestSession(() =>
        storedBookingSource("gone@example.com", "", "OTHERTOKEN1"),
      ),
    ).toBeNull();
    expect(
      await withTestSession(() =>
        storedBookingSource("nobody@example.com", "", "GONETOKEN1"),
      ),
    ).toBeNull();
  });
});

describeWithEnv("contact-tokens", { db: true }, () => {
  it("order activity splits the count by source, leaving outreach stats intact", async () => {
    const contact = emailOnly("bookings@example.com");
    const hash = await contactHash(contact);
    await withTestSession(() => recordContacts([hash], "Newsletter"));
    for (const [source, token] of [
      ["public", "tok-pub-1"],
      ["public", "tok-pub-2"],
      ["admin", "tok-adm-1"],
    ] as const) {
      await recordLine(contact, source, token);
    }

    const record = await withTestSession(() => getContactRecord(hash));
    expect(record.publicBookingCount).toBe(2);
    expect(record.adminBookingCount).toBe(1);
    expect(record.contactCount).toBe(1);
    expect(record.lastSubject).toBe("Newsletter");
  });

  /** Seed one order-activity case, then assert what each contact reads. */
  const expectOrderActivity = async (
    activity: OrderActivityCase,
  ): Promise<void> => {
    for (const [contact, { source, token }] of activity.bookings) {
      await recordLine(contact, source, token);
    }
    for (const [contact, tokens] of activity.reads ?? []) {
      expect(await readContact(contact)).toEqual(tokens);
    }
    if (activity.counts) await expectCounts(activity.counts);
    const [left, right] = activity.markers ?? [];
    if (left && right) {
      expect(
        firstMarkerFrom(await tokenBlobFor(await contactHash(left))),
      ).not.toBe(firstMarkerFrom(await tokenBlobFor(await contactHash(right))));
    }
  };

  for (const activity of orderActivityCases) {
    it(activity.name, () => expectOrderActivity(activity));
  }

  it("reads no booking tokens for a missing contact", async () => {
    expect(
      await readBookingTokens(await hashEmail("nobody@example.com")),
    ).toEqual([]);
  });

  /** Seed one sync case, run its move, then assert each read and the blob. */
  const expectSync = async (syncCase: SyncCase): Promise<void> => {
    if (syncCase.seedUnreadable) {
      await storeUnreadableLine(await contactHash(syncCase.from));
    }
    for (const { source, token } of syncCase.seed ?? []) {
      await recordLine(syncCase.from, source, token);
    }
    await syncToken(
      syncCase.token,
      syncCase.from,
      syncCase.to,
      syncCase.hasBooking,
    );
    for (const [contact, tokens] of syncCase.reads) {
      expect(await readContact(contact)).toEqual(tokens);
    }
    const { blob, counts } = syncCase;
    if (blob) {
      expect(await tokenBlobFor(await contactHash(blob.contact))).toBe(
        blob.blob,
      );
    }
    if (counts) await expectCounts(counts);
  };

  for (const syncCase of syncCases) {
    it(syncCase.name, () => expectSync(syncCase));
  }

  it("syncAttendeeContactTokens does not recreate an erased unchanged contact", async () => {
    const contact = emailOnly("erased-token@example.com");
    const hash = await contactHash(contact);
    await recordLine(contact, "public", "tok-erased");
    expect(await forgetContact(hash)).toBe(1);

    await syncToken("tok-erased", contact, contact);

    expect(
      await queryOne<{ contact_hash: string }>(
        sql`SELECT contact_hash FROM contact_preferences WHERE contact_hash = ${hash}`,
      ),
    ).toBeNull();
  });

  it("syncAttendeeContactTokens adds to an unchanged contact whose last token moved away", async () => {
    const contact = emailOnly("emptied-token@example.com");
    await recordLine(contact, "public", "tok-moved");
    await syncToken("tok-moved", contact, emailOnly("moved-to@example.com"));
    expect(await tokenBlobFor(await contactHash(contact))).toBe("");

    await syncToken("tok-kept", contact, contact);

    expect(await readContact(contact)).toEqual([
      { source: "admin", token: "tok-kept" },
    ]);
  });

  it("a real create appends the new attendee's ticket token", async () => {
    const listing = await createTestListing({ maxAttendees: 5, name: "Tok" });
    const attendee = await bookTestAttendee(
      [{ listingId: listing.id }],
      "Real",
      "real-token@example.com",
    );
    expect(
      await readBookingTokens(await hashEmail("real-token@example.com")),
    ).toEqual([{ source: "public", token: attendee.ticket_token }]);
  });

  it("a no-quantity create does not append a ticket token", async () => {
    const listing = await createTestListing({ maxAttendees: 5, name: "None" });
    await createTestAttendeeDirect(
      listing.id,
      "No Quantity",
      "noqty-token@example.com",
      0,
    );
    expect(
      await readBookingTokens(await hashEmail("noqty-token@example.com")),
    ).toEqual([]);
  });
});
