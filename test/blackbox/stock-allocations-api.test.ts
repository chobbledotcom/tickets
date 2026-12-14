/**
 * Black-box tests for the booking stock allocations admin API:
 * Friday-evening weekend pre-assignment, half-open date-window conflict rules,
 * physical checkout locking, direct checkout, cancel, mark_lost with warnings,
 * kit DAG auto-allocation, idempotency, concurrency races, and fault rollback.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  ALLOC_PATH,
  addDailyListing,
  allocateApi,
  allocationRefusal,
  bookAttendeeLine,
  createAllocation,
  listedAllocations,
  moveAllocation,
  transitionAllocationApi,
} from "#test/blackbox/stock-allocations.ts";
import {
  addBulkItem,
  addItem,
  itemBody,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock-items.ts";
import { raced } from "#test/blackbox/stock-locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withStockMovementFault } from "#test-utils/db-fault.ts";

describeWithEnv("blackbox > stock allocations API", { db: true }, () => {
  describe("Friday-evening weekend planning & physical checkout lock", () => {
    it("allows adjacent weekend reservations on one unit, blocks overlaps, and enforces exclusive checkout", async () => {
      const room = await stockRoom();
      const listing = await addDailyListing(room.api, "Bell Tent Hire");
      const tent = await addItem(room.api, itemBody(room, { sku: "TENT-01" }));

      const alice = await bookAttendeeLine(room.api, room.app, {
        date: "2026-12-19",
        durationDays: 1,
        listingId: listing.id,
        name: "Alice Sat",
      });
      const dave = await bookAttendeeLine(room.api, room.app, {
        date: "2026-12-20",
        durationDays: 1,
        listingId: listing.id,
        name: "Dave Sun",
      });
      const carol = await bookAttendeeLine(room.api, room.app, {
        date: "2026-12-19",
        durationDays: 2,
        listingId: listing.id,
        name: "Carol Weekend",
      });

      const aliceAlloc = (
        await createAllocation(room.api, {
          listing_attendee_id: alice.listingAttendeeId,
          status: "reserved",
          stock_item_id: tent.id,
        })
      ).allocation;
      const daveAlloc = (
        await createAllocation(room.api, {
          listing_attendee_id: dave.listingAttendeeId,
          status: "reserved",
          stock_item_id: tent.id,
        })
      ).allocation;

      expect(savedItem(await room.api.get(`${PATH}/${tent.id}`)).status).toBe(
        "reserved",
      );

      // Carol overlaps both Saturday and Sunday -> 409 date_conflict.
      const overlap = await allocateApi(room.api, {
        listing_attendee_id: carol.listingAttendeeId,
        status: "reserved",
        stock_item_id: tent.id,
      });
      expect(overlap.status).toBe(409);
      expect(overlap.body).toMatchObject({
        code: "date_conflict",
        conflict_day: "2026-12-19",
      });

      // Saturday: Alice checks out TENT-01.
      const aliceOut = (
        await moveAllocation(
          room.api,
          aliceAlloc.id,
          "check_out",
          aliceAlloc.revision,
        )
      ).allocation;
      expect(aliceOut.status).toBe("checked_out");
      expect(savedItem(await room.api.get(`${PATH}/${tent.id}`)).status).toBe(
        "checked_out",
      );

      // Dave cannot check out while Alice still has the physical unit.
      const daveBlocked = await transitionAllocationApi(
        room.api,
        daveAlloc.id,
        "check_out",
        daveAlloc.revision,
      );
      expect([
        daveBlocked.status,
        (daveBlocked.body as { error: string }).error,
      ]).toEqual(allocationRefusal("item_checked_out"));

      // Alice returns -> item drops to reserved (Dave's Sunday reservation remains!).
      await moveAllocation(room.api, aliceOut.id, "return", aliceOut.revision);
      expect(savedItem(await room.api.get(`${PATH}/${tent.id}`)).status).toBe(
        "reserved",
      );

      // Sunday: Dave checks out and returns -> item returns to available.
      const daveOut = (
        await moveAllocation(
          room.api,
          daveAlloc.id,
          "check_out",
          daveAlloc.revision,
        )
      ).allocation;
      expect(savedItem(await room.api.get(`${PATH}/${tent.id}`)).status).toBe(
        "checked_out",
      );
      await moveAllocation(room.api, daveOut.id, "return", daveOut.revision);
      expect(savedItem(await room.api.get(`${PATH}/${tent.id}`)).status).toBe(
        "available",
      );
    });
  });

  describe("direct checkout, cancel, and mark_lost with warnings", () => {
    it("supports direct checked_out creation, cancel, and unit mark_lost warning future bookings", async () => {
      const room = await stockRoom();
      const listing = await addDailyListing(room.api, "Generator Hire");
      const gen = await addItem(room.api, itemBody(room, { sku: "GEN-01" }));

      const alice = await bookAttendeeLine(room.api, room.app, {
        date: "2026-12-19",
        durationDays: 1,
        listingId: listing.id,
        name: "Alice",
      });
      const dave = await bookAttendeeLine(room.api, room.app, {
        date: "2026-12-20",
        durationDays: 1,
        listingId: listing.id,
        name: "Dave",
      });

      const direct = (
        await createAllocation(room.api, {
          listing_attendee_id: alice.listingAttendeeId,
          status: "checked_out",
          stock_item_id: gen.id,
        })
      ).allocation;
      expect(direct.status).toBe("checked_out");
      expect(savedItem(await room.api.get(`${PATH}/${gen.id}`)).status).toBe(
        "checked_out",
      );

      // Cannot cancel a checked_out allocation.
      const badCancel = await transitionAllocationApi(
        room.api,
        direct.id,
        "cancel",
        direct.revision,
      );
      expect(badCancel.status).toBe(409);

      // Dave holds a future reservation for Sunday.
      const daveRes = (
        await createAllocation(room.api, {
          listing_attendee_id: dave.listingAttendeeId,
          status: "reserved",
          stock_item_id: gen.id,
        })
      ).allocation;

      // Cannot mark_lost from reserved.
      const badLost = await transitionAllocationApi(
        room.api,
        daveRes.id,
        "mark_lost",
        daveRes.revision,
      );
      expect(badLost.status).toBe(409);

      // Alice marks the checked-out unit lost -> item moves to missing and warns about Dave.
      const lost = await moveAllocation(
        room.api,
        direct.id,
        "mark_lost",
        direct.revision,
      );
      expect(lost.allocation.status).toBe("lost");
      expect(lost.warnings.map((w) => w.kind)).toEqual([
        "unit_future_reservations",
      ]);
      expect(savedItem(await room.api.get(`${PATH}/${gen.id}`)).status).toBe(
        "missing",
      );

      // Cancelling Dave's reservation works cleanly and leaves missing status intact.
      const cancelled = await moveAllocation(
        room.api,
        daveRes.id,
        "cancel",
        daveRes.revision,
      );
      expect(cancelled.allocation.status).toBe("cancelled");
      expect(savedItem(await room.api.get(`${PATH}/${gen.id}`)).status).toBe(
        "missing",
      );
    });

    it("enforces bulk sweep-line peaks and decrements bulk quantity on mark_lost with shortage warning", async () => {
      const room = await stockRoom();
      const listing = await addDailyListing(room.api, "Cable Pack");
      const cables = await addBulkItem(room, { quantity: 5, sku: "CBL-5" });

      const sat = await bookAttendeeLine(room.api, room.app, {
        date: "2026-12-19",
        durationDays: 1,
        listingId: listing.id,
        name: "Sat Crew",
      });
      const sun = await bookAttendeeLine(room.api, room.app, {
        date: "2026-12-20",
        durationDays: 1,
        listingId: listing.id,
        name: "Sun Crew",
      });

      const satAlloc = (
        await createAllocation(room.api, {
          listing_attendee_id: sat.listingAttendeeId,
          quantity: 3,
          status: "checked_out",
          stock_item_id: cables.id,
        })
      ).allocation;

      // Over-allocating on Saturday (3 + 3 = 6 > 5) is refused with 409 insufficient_quantity.
      const overSat = await allocateApi(room.api, {
        listing_attendee_id: sat.listingAttendeeId,
        quantity: 3,
        status: "reserved",
        stock_item_id: cables.id,
      });
      expect(overSat.status).toBe(409);
      expect(overSat.body).toMatchObject({
        available: 2,
        code: "insufficient_quantity",
        requested: 3,
      });

      // Sunday can reserve 4 cables (non-overlapping day).
      await createAllocation(room.api, {
        listing_attendee_id: sun.listingAttendeeId,
        quantity: 4,
        status: "reserved",
        stock_item_id: cables.id,
      });

      // Saturday loses 3 cables -> quantity drops 5 -> 2 and warns about Sunday's 4-cable shortage.
      const lost = await moveAllocation(
        room.api,
        satAlloc.id,
        "mark_lost",
        satAlloc.revision,
      );
      expect(lost.allocation.status).toBe("lost");
      expect(lost.warnings.map((w) => w.kind)).toEqual([
        "bulk_future_shortage",
      ]);
      expect(
        savedItem(await room.api.get(`${PATH}/${cables.id}`)).quantity,
      ).toBe(2);
    });
  });

  describe("kit DAG auto-allocation, idempotency, filters, races, and faults", () => {
    it("allocates required kit accessories atomically and reports kit_blocked when an accessory conflicts", async () => {
      const room = await stockRoom();
      const listing = await addDailyListing(room.api, "PA Package");
      const pa = await addItem(room.api, itemBody(room, { sku: "PA-01" }));
      const mic = await addItem(
        room.api,
        itemBody(room, {
          item_kind: "accessory",
          name: "Mic",
          sku: "MIC-01",
        }),
      );
      const cables = await addBulkItem(room, { quantity: 4, sku: "CBL-KIT" });
      expect(
        (
          await room.api.post(`${PATH}/${pa.id}/accessories`, {
            accessory_item_id: mic.id,
            quantity_required: 1,
            required_in_kit: true,
          })
        ).status,
      ).toBe(201);
      expect(
        (
          await room.api.post(`${PATH}/${pa.id}/accessories`, {
            accessory_item_id: cables.id,
            quantity_required: 2,
            required_in_kit: true,
          })
        ).status,
      ).toBe(201);

      const sat1 = await bookAttendeeLine(room.api, room.app, {
        date: "2026-12-19",
        durationDays: 1,
        listingId: listing.id,
        name: "Band 1",
      });
      const sat2 = await bookAttendeeLine(room.api, room.app, {
        date: "2026-12-19",
        durationDays: 1,
        listingId: listing.id,
        name: "Band 2",
      });

      // Reserve mic for Band 2 first -> Band 1 with include_kit: true must fail with 409 kit_blocked.
      const micHold = (
        await createAllocation(room.api, {
          listing_attendee_id: sat2.listingAttendeeId,
          status: "reserved",
          stock_item_id: mic.id,
        })
      ).allocation;

      const blocked = await allocateApi(room.api, {
        include_kit: true,
        listing_attendee_id: sat1.listingAttendeeId,
        status: "reserved",
        stock_item_id: pa.id,
      });
      expect(blocked.status).toBe(409);
      expect(blocked.body).toMatchObject({
        blockers: [{ reason: "date_conflict", sku: "MIC-01" }],
        code: "kit_blocked",
      });
      expect(
        await listedAllocations(room.api, `?stock_item_id=${pa.id}`),
      ).toEqual([]);

      // Cancel mic hold, then include_kit allocates PA + MIC + 2 cables atomically.
      await moveAllocation(room.api, micHold.id, "cancel", micHold.revision);
      const kit = await createAllocation(room.api, {
        include_kit: true,
        listing_attendee_id: sat1.listingAttendeeId,
        status: "reserved",
        stock_item_id: pa.id,
      });
      expect(kit.allocation.stock_item_id).toBe(pa.id);
      expect(
        kit.accessory_allocations
          .map((row) => [row.stock_item_id, row.quantity])
          .toSorted((a, b) => a[0]! - b[0]!),
      ).toEqual([
        [mic.id, 1],
        [cables.id, 2],
      ]);
    });

    it("replays idempotent creates, rejects mismatched keys, filters lists, and serializes races", async () => {
      const room = await stockRoom();
      const listing = await addDailyListing(room.api, "Rig Hire");
      const rig = await addItem(room.api, itemBody(room, { sku: "RIG-01" }));
      const a = await bookAttendeeLine(room.api, room.app, {
        date: "2026-12-19",
        durationDays: 1,
        listingId: listing.id,
        name: "Order A",
      });
      const b = await bookAttendeeLine(room.api, room.app, {
        date: "2026-12-19",
        durationDays: 1,
        listingId: listing.id,
        name: "Order B",
      });

      const first = await createAllocation(room.api, {
        idempotency_key: "alloc-key-1",
        listing_attendee_id: a.listingAttendeeId,
        status: "reserved",
        stock_item_id: rig.id,
      });
      expect(first.replayed).toBe(false);

      const replay = await allocateApi(room.api, {
        idempotency_key: "alloc-key-1",
        listing_attendee_id: a.listingAttendeeId,
        status: "reserved",
        stock_item_id: rig.id,
      });
      expect(replay.status).toBe(200);
      expect(replay.body).toMatchObject({
        allocation: { id: first.allocation.id },
        replayed: true,
      });

      const mismatch = await allocateApi(room.api, {
        idempotency_key: "alloc-key-1",
        listing_attendee_id: b.listingAttendeeId,
        status: "reserved",
        stock_item_id: rig.id,
      });
      expect(mismatch.status).toBe(409);

      // List filters & single GET + invalid params.
      expect(
        await listedAllocations(
          room.api,
          `?attendee_id=${a.attendeeId}&status=reserved`,
        ),
      ).toEqual([first.allocation]);
      expect(
        await listedAllocations(
          room.api,
          `?listing_attendee_id=${b.listingAttendeeId}`,
        ),
      ).toEqual([]);
      expect(
        (await room.api.get(`${ALLOC_PATH}/${first.allocation.id}`)).status,
      ).toBe(200);
      expect((await room.api.get(`${ALLOC_PATH}/9999`)).status).toBe(404);
      expect((await room.api.get(`${ALLOC_PATH}?status=bogus`)).status).toBe(
        400,
      );
      expect((await room.api.get(`${ALLOC_PATH}?attendee_id=0`)).status).toBe(
        400,
      );

      // Stale revision on transition -> 409.
      expect(
        (
          await transitionAllocationApi(
            room.api,
            first.allocation.id,
            "check_out",
            first.allocation.revision + 5,
          )
        ).status,
      ).toBe(409);

      // Concurrent overlapping reservations on a fresh unit -> exactly one 201 and one 409.
      const rig2 = await addItem(room.api, itemBody(room, { sku: "RIG-02" }));
      const racedRes = await raced([
        allocateApi(room.api, {
          listing_attendee_id: a.listingAttendeeId,
          status: "reserved",
          stock_item_id: rig2.id,
        }),
        allocateApi(room.api, {
          listing_attendee_id: b.listingAttendeeId,
          status: "reserved",
          stock_item_id: rig2.id,
        }),
      ]);
      expect(racedRes.map(([status]) => status)).toEqual([201, 409]);

      // SQLite movement fault injection rolls back allocation write cleanly.
      const rig3 = await addItem(room.api, itemBody(room, { sku: "RIG-03" }));
      await expect(
        withStockMovementFault("status_change")(() =>
          allocateApi(room.api, {
            listing_attendee_id: a.listingAttendeeId,
            status: "reserved",
            stock_item_id: rig3.id,
          }),
        ),
      ).rejects.toThrow("stock movement write refused");
      expect(
        await listedAllocations(room.api, `?stock_item_id=${rig3.id}`),
      ).toEqual([]);
      expect(savedItem(await room.api.get(`${PATH}/${rig3.id}`)).status).toBe(
        "available",
      );
    });
  });
});
