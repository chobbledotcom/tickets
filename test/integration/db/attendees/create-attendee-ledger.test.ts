import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  attendeeAccount,
  revenueAccount,
  WORLD,
} from "#accounting/accounts.ts";
import { allTransfers, transfersByAccount } from "#accounting/queries.ts";
import { postTransfersTx } from "#accounting/store.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import type { TxScope } from "#db/client.ts";
import type { TransferInput } from "#shared/ledger/types.ts";
import { accountBalance } from "#test-utils/account-balance.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withBookingLineWriteFault } from "#test-utils/db-fault.ts";
import {
  expectNoAttendeesForListings,
  getAttendeesRaw,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { attendeeCount } from "#test-utils/reservation/helpers.ts";

const saleAndPayment = (
  listingId: number,
  attendeeId: number,
): TransferInput[] => [
  {
    amount: 5000,
    destination: revenueAccount(listingId),
    eventGroup: "evt-1",
    occurredAt: "2026-06-21T00:00:00.000Z",
    reference: "sale",
    source: attendeeAccount(attendeeId),
  },
  {
    amount: 5000,
    destination: attendeeAccount(attendeeId),
    eventGroup: "evt-1",
    occurredAt: "2026-06-21T00:00:00.000Z",
    reference: "pay",
    source: WORLD,
  },
];

describeWithEnv(
  "db > attendees > createAttendeeAtomic + ledger",
  { db: true },
  () => {
    it("posts the ledger legs atomically with the booking", async () => {
      const listing = await createTestListing({ maxAttendees: 5 });
      const extra = await createTestListing({ maxAttendees: 5 });
      const postLedger = async (
        tx: TxScope,
        attendeeId: number,
      ): Promise<void> => {
        await postTransfersTx(tx, saleAndPayment(listing.id, attendeeId));
      };

      const result = await attendeesApi.createAttendeeAtomic(
        {
          bookings: [
            { listingId: listing.id, quantity: 1 },
            { listingId: extra.id, quantity: 2 },
          ],
          email: "a@b.c",
          name: "A",
        },
        postLedger,
      );

      expect(result.success).toBe(true);
      if (!result.success) return;
      const attendeeId = result.attendees[0]!.id;
      expect(result.attendees.map((row) => [row.id, row.listing_id])).toEqual([
        [attendeeId, listing.id],
        [attendeeId, extra.id],
      ]);
      expect(await getAttendeesRaw(extra.id)).toMatchObject([
        { id: attendeeId, quantity: 2 },
      ]);
      expect(await accountBalance(revenueAccount(listing.id))).toBe(5000);
      // Sale (-5000) plus payment (+5000) nets to nothing owed.
      expect(await accountBalance(attendeeAccount(attendeeId))).toBe(0);
      expect(
        (await transfersByAccount(attendeeAccount(attendeeId))).length,
      ).toBe(2);
    });

    it("rolls back the attendee and bookings when the ledger post throws", async () => {
      const listing = await createTestListing({ maxAttendees: 5 });
      const failingPost = (): Promise<void> => {
        throw new Error("ledger boom");
      };

      await expect(
        attendeesApi.createAttendeeAtomic(
          {
            bookings: [{ listingId: listing.id, quantity: 1 }],
            email: "a@b.c",
            name: "A",
          },
          failingPost,
        ),
      ).rejects.toThrow("ledger boom");

      expect((await getAttendeesRaw(listing.id)).length).toBe(0);
      expect((await allTransfers()).length).toBe(0);
    });

    const unexpectedPost = (): Promise<never> => {
      throw new Error("Ledger work ran after a capacity refusal");
    };

    it("rolls back at the first full line before a later SQL constraint", async () => {
      const open = await createTestListing({ maxAttendees: 5 });
      const full = await createTestListing({ maxAttendees: 1 });
      const later = await createTestListing({ maxAttendees: 5 });
      const before = await attendeeCount();
      const create = () =>
        attendeesApi.createAttendeeAtomic(
          {
            bookings: [
              { listingId: open.id, quantity: 1 },
              { listingId: full.id, quantity: 2 },
              { listingId: later.id, quantity: 1 },
            ],
            email: "a@b.c",
            name: "A",
          },
          unexpectedPost,
        );

      expect(await withBookingLineWriteFault(later.id)(create)).toEqual({
        listingIds: [full.id],
        reason: "capacity_exceeded",
        success: false,
      });
      await expectNoAttendeesForListings([open.id, full.id, later.id]);
      expect(await attendeeCount()).toBe(before);
      expect(await allTransfers()).toEqual([]);
    });

    it("returns capacity_exceeded without posting when no booking fits", async () => {
      const listing = await createTestListing({ maxAttendees: 1 });

      const result = await attendeesApi.createAttendeeAtomic(
        {
          bookings: [{ listingId: listing.id, quantity: 2 }],
          email: "a@b.c",
          name: "A",
        },
        unexpectedPost,
      );

      expect(result).toEqual({
        listingIds: [listing.id],
        reason: "capacity_exceeded",
        success: false,
      });
      await expectNoAttendeesForListings([listing.id]);
      expect(await allTransfers()).toEqual([]);
    });
  },
);
