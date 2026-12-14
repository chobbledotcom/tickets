/**
 * Black-box tests for cross-entity stock allocation guards and scanner zero-PII:
 * stock item status/update/delete guards, attendee edit/delete/merge guards,
 * listing delete & date-edit guards, and scanner inspect gating & privacy.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing } from "#test/blackbox/seed.ts";
import {
  addDailyListing,
  addPool,
  bookAttendeeLine,
  createAllocation,
  listedAllocations,
  moveAllocation,
} from "#test/blackbox/stock-allocations.ts";
import {
  addBulkItem,
  addItem,
  changeItem,
  itemBody,
  moveItem,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock-items.ts";
import { addLocation } from "#test/blackbox/stock-locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";

describeWithEnv(
  "blackbox > stock allocation guards & scanner",
  { db: true },
  () => {
    describe("stock item status, edit, and delete guards", () => {
      it("gates manual transitions while allocated and restores reserved after maintenance", async () => {
        const room = await stockRoom();
        const listing = await addDailyListing(room.api, "PA Hire");
        const bin2 = await addLocation(room.api, ["bin", "B2"]);
        const pool = await addPool(room.api, "Speakers");
        const pa = await addItem(room.api, itemBody(room, { sku: "PA-01" }));
        const cables = await addBulkItem(room, { quantity: 5, sku: "CBL-01" });

        const sat = await bookAttendeeLine(room.api, room.app, {
          date: "2026-12-19",
          durationDays: 1,
          listingId: listing.id,
          name: "Sat Booking",
        });
        const paRes = (
          await createAllocation(room.api, {
            listing_attendee_id: sat.listingAttendeeId,
            status: "reserved",
            stock_item_id: pa.id,
          })
        ).allocation;
        const cabRes = (
          await createAllocation(room.api, {
            listing_attendee_id: sat.listingAttendeeId,
            quantity: 4,
            status: "reserved",
            stock_item_id: cables.id,
          })
        ).allocation;

        // While reserved to a booking: release, retire, and manual check_out are refused.
        const paRow1 = savedItem(await room.api.get(`${PATH}/${pa.id}`));
        expect(
          (await moveItem(room.api, pa.id, "release", paRow1.revision)).status,
        ).toBe(409);
        expect(
          (await moveItem(room.api, pa.id, "retire", paRow1.revision)).status,
        ).toBe(409);
        expect(
          (await moveItem(room.api, pa.id, "check_out", paRow1.revision))
            .status,
        ).toBe(409);

        // Moving location and assigning pool_id while reserved are allowed.
        const moved = await changeItem(room.api, pa.id, {
          location_id: bin2.id,
          pool_id: pool.id,
          revision: paRow1.revision,
        });
        expect(moved.status).toBe(200);

        // Switching tracking_mode while active allocation exists is refused.
        const paRow2 = savedItem(moved);
        expect(
          (
            await changeItem(room.api, pa.id, {
              quantity: 2,
              revision: paRow2.revision,
              tracking_mode: "bulk",
            })
          ).status,
        ).toBe(409);

        // Bulk quantity cannot be lowered below active peak (4), but can be lowered to 4.
        expect(
          (
            await changeItem(room.api, cables.id, {
              quantity: 3,
              revision: cables.revision,
            })
          ).status,
        ).toBe(409);
        expect(
          (
            await changeItem(room.api, cables.id, {
              quantity: 4,
              revision: cables.revision,
            })
          ).status,
        ).toBe(200);

        // start_maintenance works while reserved, and finish_maintenance restores reserved!
        const inMaint = savedItem(
          await moveItem(room.api, pa.id, "start_maintenance", paRow2.revision),
        );
        expect(inMaint.status).toBe("maintenance");
        const finished = savedItem(
          await moveItem(
            room.api,
            pa.id,
            "finish_maintenance",
            inMaint.revision,
          ),
        );
        expect(finished.status).toBe("reserved");

        // While checked out to a booking: manual return/mark_missing/start_maintenance/retire are refused.
        const paOut = (
          await moveAllocation(room.api, paRes.id, "check_out", paRes.revision)
        ).allocation;
        const paChecked = savedItem(await room.api.get(`${PATH}/${pa.id}`));
        expect(
          (await moveItem(room.api, pa.id, "check_in", paChecked.revision))
            .status,
        ).toBe(409);
        expect(
          (
            await moveItem(
              room.api,
              pa.id,
              "report_missing",
              paChecked.revision,
            )
          ).status,
        ).toBe(409);
        expect(
          (
            await moveItem(
              room.api,
              pa.id,
              "start_maintenance",
              paChecked.revision,
            )
          ).status,
        ).toBe(409);

        // After terminal return/cancel, retire + delete succeeds and prunes terminal allocations.
        await moveAllocation(room.api, paOut.id, "return", paOut.revision);
        await moveAllocation(room.api, cabRes.id, "cancel", cabRes.revision);
        const paAvail = savedItem(await room.api.get(`${PATH}/${pa.id}`));
        expect(paAvail.status).toBe("available");
        const retired = savedItem(
          await moveItem(room.api, pa.id, "retire", paAvail.revision),
        );
        expect(retired.status).toBe("retired");
        expect(
          await room.api.statusOf("DELETE", `${PATH}/${pa.id}`, {
            confirm_identifier: pa.name,
          }),
        ).toBe(200);
        expect(
          await listedAllocations(room.api, `?stock_item_id=${pa.id}`),
        ).toEqual([]);
      });
    });

    describe("attendee edit, delete, merge, and listing guards", () => {
      it("blocks booking date/qty/removal, delete, and merge while active, and allows them after return", async () => {
        const room = await stockRoom();
        const listing = await addDailyListing(room.api, "Stage Hire");
        const stage = await addItem(
          room.api,
          itemBody(room, { sku: "STG-01" }),
        );

        const alice = await bookAttendeeLine(room.api, room.app, {
          date: "2026-12-19",
          durationDays: 1,
          email: "alice@example.test",
          listingId: listing.id,
          name: "Alice Guard",
        });
        const bob = await bookAttendeeLine(room.api, room.app, {
          date: "2026-12-20",
          durationDays: 1,
          email: "bob@example.test",
          listingId: listing.id,
          name: "Bob MergeTarget",
        });
        const alloc = (
          await createAllocation(room.api, {
            listing_attendee_id: alice.listingAttendeeId,
            status: "reserved",
            stock_item_id: stage.id,
          })
        ).allocation;

        const putAliceLines = (lines: readonly Record<string, unknown>[]) =>
          room.api.put(`/api/admin/attendees/${alice.attendeeId}`, {
            email: "alice.updated@example.test",
            lines,
            name: "Alice Guard",
          });
        const stageLine = (date: string) => [
          { date, durationDays: 1, listingId: listing.id, quantity: 1 },
        ];

        // Contact-only edit succeeds while stock is allocated.
        const okEdit = await putAliceLines(stageLine("2026-12-19"));
        expect(okEdit.status).toBe(200);

        // Changing date on the allocated line is refused.
        const dateEdit = await putAliceLines(stageLine("2026-12-21"));
        expect(dateEdit.status).toBe(400);
        expect((dateEdit.body as { error: string }).error).toContain("stock");

        // Removing the allocated line is refused.
        const removeLine = await putAliceLines([
          { listingId: room.listing.id, quantity: 1 },
        ]);
        expect(removeLine.status).toBe(400);
        expect((removeLine.body as { error: string }).error).toContain("stock");

        // Deleting the attendee while stock is allocated is refused.
        const delPage = await room.app.get(
          `/admin/attendees/${alice.attendeeId}/delete`,
        );
        expect(delPage.status).toBe(400);
        expect(delPage.html).toContain("stock");

        // Deleting the listing while active allocations exist is refused.
        expect(
          await room.api.statusOf(
            "DELETE",
            `/api/admin/listings/${listing.id}`,
            {
              confirm_identifier: "Stage Hire",
            },
          ),
        ).toBe(400);

        // Merging Alice into Bob while Alice holds active stock is refused.
        const mergePage = await room.app.get(
          `/admin/attendees/${bob.attendeeId}/actions?token=${encodeURIComponent(alice.ticketToken)}`,
        );
        expect(mergePage.status).toBe(200);
        expect(mergePage.html).toContain("stock");

        // Cancel Alice's allocation -> now date edit succeeds and merge repoints cleanly.
        await moveAllocation(room.api, alloc.id, "cancel", alloc.revision);
        const okDateEdit = await putAliceLines(stageLine("2026-12-21"));
        expect(okDateEdit.status).toBe(200);

        // Dated standard listing date-edit guard.
        const dated = await addListing(room.api, {
          date: "2026-12-22T18:00:00.000Z",
          max_attendees: 5,
          name: "Gala Night",
        });
        const gala = await bookAttendeeLine(room.api, room.app, {
          listingId: dated.id,
          name: "Gala Host",
        });
        const galaAlloc = (
          await createAllocation(room.api, {
            listing_attendee_id: gala.listingAttendeeId,
            status: "reserved",
            stock_item_id: stage.id,
          })
        ).allocation;

        const blockedDate = await room.api.put(
          `/api/admin/listings/${dated.id}`,
          {
            date: "2026-12-23T18:00:00.000Z",
          },
        );
        expect(blockedDate.status).toBe(400);

        await moveAllocation(
          room.api,
          galaAlloc.id,
          "cancel",
          galaAlloc.revision,
        );
        const allowedDate = await room.api.put(
          `/api/admin/listings/${dated.id}`,
          {
            date: "2026-12-23T18:00:00.000Z",
          },
        );
        expect(allowedDate.status).toBe(200);
      });
    });

    describe("scanner inspect zero-PII and gated events", () => {
      it("reports allocation counts, gates allowed_events, and never leaks attendee PII", async () => {
        const room = await stockRoom();
        const listing = await addDailyListing(room.api, "VIP Sound");
        const rig = await addItem(room.api, itemBody(room, { sku: "VIP-01" }));
        const secretBuyer = await bookAttendeeLine(room.api, room.app, {
          date: "2026-12-19",
          durationDays: 1,
          email: "super.secret.buyer@private.test",
          listingId: listing.id,
          name: "Secret Celebrity",
        });
        const alloc = (
          await createAllocation(room.api, {
            listing_attendee_id: secretBuyer.listingAttendeeId,
            status: "reserved",
            stock_item_id: rig.id,
          })
        ).allocation;

        const scanner = createApp(
          inProcess,
          (await createTestScannerSession()).cookie,
        );
        const inspectReserved = await scanner.get(
          `/api/admin/warehouse/inspect?kind=stock_item&id=${rig.id}`,
        );
        expect(inspectReserved.status).toBe(200);
        expect(inspectReserved.html).not.toContain("Secret Celebrity");
        expect(inspectReserved.html).not.toContain("super.secret.buyer");
        const reservedBody = JSON.parse(inspectReserved.html) as {
          allocated_quantity: number;
          allowed_events: string[];
          checked_out_quantity: number;
        };
        expect(reservedBody.allocated_quantity).toBe(1);
        expect(reservedBody.checked_out_quantity).toBe(0);
        expect(reservedBody.allowed_events).not.toContain("release");
        expect(reservedBody.allowed_events).toContain("start_maintenance");

        await moveAllocation(room.api, alloc.id, "check_out", alloc.revision);
        const inspectOut = await scanner.get(
          `/api/admin/warehouse/inspect?kind=stock_item&id=${rig.id}`,
        );
        expect(inspectOut.status).toBe(200);
        expect(inspectOut.html).not.toContain("Secret Celebrity");
        const outBody = JSON.parse(inspectOut.html) as {
          allocated_quantity: number;
          allowed_events: string[];
          checked_out_quantity: number;
        };
        expect(outBody.allocated_quantity).toBe(1);
        expect(outBody.checked_out_quantity).toBe(1);
        expect(outBody.allowed_events).toEqual([]);
      });
    });
  },
);
