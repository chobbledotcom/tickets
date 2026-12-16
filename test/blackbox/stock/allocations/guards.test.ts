import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { t } from "#i18n";
import { WarehouseInspectResponseSchema } from "#shared/admin-api-stock.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing } from "#test/blackbox/seed.ts";
import {
  addPool,
  allocationConflict,
  hire,
  SAT,
  SUN,
} from "#test/blackbox/stock/allocations/helpers.ts";
import {
  changeItem,
  moveItem,
  PATH,
  savedItem,
} from "#test/blackbox/stock/items.ts";
import { addLocation, refusalOf } from "#test/blackbox/stock/locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";

describeWithEnv("blackbox > stock allocation guards", { db: true }, () => {
  it("guards active items and restores reserved after maintenance", async () => {
    const room = await hire("PA Hire");
    const { api } = room;
    const bin = await addLocation(api, ["bin", "B2"]);
    const pool = await addPool(api, "Speakers");
    const pa = await room.unit("PA-01");
    const cables = await room.bulk("CBL-01", 5);
    const sat = await room.book("Sat Booking", SAT);
    const speaker = await room.reserve(sat, pa);
    const cableHold = await room.reserve(sat, cables, 4);

    const refused = async (...events: Parameters<typeof moveItem>[2][]) => {
      const { revision } = await room.current(pa);
      for (const event of events) {
        expect((await moveItem(api, pa.id, event, revision)).status).toBe(409);
      }
      return revision;
    };
    const revision = await refused("release", "retire", "check_out");
    const moved = await changeItem(api, pa.id, {
      location_id: bin.id,
      pool_id: pool.id,
      revision,
    });
    expect(moved.status).toBe(200);
    const switched = await changeItem(api, pa.id, {
      quantity: 2,
      revision: savedItem(moved).revision,
      tracking_mode: "bulk",
    });
    expect(switched.status).toBe(409);

    const resize = (quantity: number) =>
      changeItem(api, cables.id, { quantity, revision: cables.revision });
    expect((await resize(3)).status).toBe(409);
    expect((await resize(4)).status).toBe(200);
    expect((await room.itemEvent(pa, "start_maintenance")).status).toBe(
      "maintenance",
    );
    expect((await room.itemEvent(pa, "finish_maintenance")).status).toBe(
      "reserved",
    );
    const { allocation } = await room.move(speaker, "check_out");
    await refused("check_in", "report_missing", "start_maintenance");

    await room.move(allocation, "return");
    await room.move(cableHold, "cancel");
    expect((await room.current(pa)).status).toBe("available");
    expect((await room.itemEvent(pa, "retire")).status).toBe("retired");
    expect(
      await api.statusOf("DELETE", `${PATH}/${pa.id}`, {
        confirm_identifier: pa.name,
      }),
    ).toBe(200);
    expect(await room.list(`?stock_item_id=${pa.id}`)).toEqual([]);
  });

  it("protects the booking and its dates until the assignment ends", async () => {
    const room = await hire("Stage Hire");
    const { api, app, daily } = room;
    const stage = await room.unit("STG-01");
    const alice = await room.book("Alice Guard", SAT, {
      email: "alice@example.test",
    });
    const bob = await room.order("Bob MergeTarget", SUN, {
      email: "bob@example.test",
    });
    const hold = await room.reserve(alice, stage);
    const edit = (line: { listingId: number; quantity: number }) =>
      api.put(`/api/admin/attendees/${alice.attendeeId}`, {
        email: "alice.updated@example.test",
        lines: [line],
        name: "Alice Guard",
      });
    const stageLine = (date: string) => ({
      date,
      durationDays: 1,
      listingId: daily.id,
      quantity: 1,
    });
    expect((await edit(stageLine(SAT))).status).toBe(200);
    const changed = stageLine("2026-12-21");
    for (const line of [changed, { listingId: room.listing.id, quantity: 1 }]) {
      expect(refusalOf(await edit(line))).toEqual([
        400,
        expect.stringContaining("stock"),
      ]);
    }
    const del = await app.get(`${alice.path}/delete`);
    expect(del.status).toBe(400);
    expect(del.html).toContain("stock");
    expect(
      await api.statusOf("DELETE", `/api/admin/listings/${daily.id}`, {
        confirm_identifier: "Stage Hire",
      }),
    ).toBe(400);
    const merge = await app.get(
      `${bob.path}/actions?token=${encodeURIComponent(alice.ticketToken)}`,
    );
    expect(merge.status).toBe(200);
    expect(merge.html).toContain("stock");
    await room.move(hold, "cancel");
    expect((await edit(changed)).status).toBe(200);

    const dated = await addListing(api, {
      date: "2026-12-22T18:00:00.000Z",
      max_attendees: 5,
      name: "Gala Night",
    });
    const gala = await room.reserve(await room.book("Gala Host", dated), stage);
    // Same calendar day with a different clock time or ISO format is allowed.
    expect(
      (
        await api.put(`/api/admin/listings/${dated.id}`, {
          date: "2026-12-22T19:00:00Z",
        })
      ).status,
    ).toBe(200);
    // Shifting the calendar day or switching standard -> daily with stock is refused.
    const reschedule = () =>
      api.put(`/api/admin/listings/${dated.id}`, {
        date: "2026-12-23T18:00:00.000Z",
      });
    expect((await reschedule()).status).toBe(400);
    const switchPage = await app.submit(`/admin/listing/${dated.id}/edit`, {
      listingType: "daily",
    });
    expect(switchPage.status).toBe(400);
    expect(switchPage.html).toContain("stock");
    await room.move(gala, "cancel");
    expect((await reschedule()).status).toBe(200);

    // Changing fixed booking duration on a daily listing with active stock is refused.
    const dailyHold = await room.reserve(alice, stage);
    expect(
      (await api.put(`/api/admin/listings/${daily.id}`, { duration_days: 3 }))
        .status,
    ).toBe(400);
    await room.move(dailyHold, "cancel");
    expect(
      (await api.put(`/api/admin/listings/${daily.id}`, { duration_days: 3 }))
        .status,
    ).toBe(200);
  });

  it("allows unit check-in recovery, post-loss bulk edits, and returns item_checked_out on direct checkout", async () => {
    const room = await hire("Recovery Hire");
    const { api } = room;
    const unit = await room.unit("REC-U1");
    const bulk = await room.bulk("REC-B1", 5);
    const sat = await room.book("Sat Guest", SAT);
    const sun = await room.book("Sun Guest", SUN);

    // Manual checkout + future reservation: operator can check in and return to reserved.
    expect((await room.itemEvent(unit, "check_out")).status).toBe(
      "checked_out",
    );
    await room.reserve(sun, unit);
    // Direct checkout while already checked_out reports item_checked_out (not item_unavailable).
    expect(
      allocationConflict(
        await room.request(sat, unit, { status: "checked_out" }),
      ).code,
    ).toBe("item_checked_out");
    // Manual check_in breaks the deadlock and restores reserved status.
    expect((await room.itemEvent(unit, "check_in")).status).toBe("reserved");

    // Bulk loss leaves stored quantity below future peak: operator can still edit & restock, not reduce further.
    const lossHold = await room.checkOut(sat, bulk, 3);
    await room.reserve(sun, bulk, 4);
    await room.move(lossHold, "mark_lost");
    const afterLoss = await room.current(bulk);
    expect(afterLoss.quantity).toBe(2);
    expect(
      (
        await changeItem(api, bulk.id, {
          name: "Renamed Recovery Batch",
          quantity: 2,
          revision: afterLoss.revision,
        })
      ).status,
    ).toBe(200);
    const afterRename = await room.current(bulk);
    expect(
      (
        await changeItem(api, bulk.id, {
          quantity: 1,
          revision: afterRename.revision,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await changeItem(api, bulk.id, {
          quantity: 3,
          revision: afterRename.revision,
        })
      ).status,
    ).toBe(200);
  });

  it("shows counts and permitted actions to scanners but no customer details", async () => {
    const room = await hire("VIP Sound");
    const rig = await room.unit("VIP-01");
    const buyer = await room.book("Secret Celebrity", SAT, {
      email: "super.secret.buyer@private.test",
    });
    const hold = await room.reserve(buyer, rig);
    const scanner = createApp(
      inProcess,
      (await createTestScannerSession()).cookie,
    );
    const inspect = async (checkedOut: number) => {
      const response = await scanner.get(
        `/api/admin/warehouse/inspect?kind=stock_item&id=${rig.id}`,
      );
      expect(response.status).toBe(200);
      expect(response.html).not.toContain("Secret Celebrity");
      expect(response.html).not.toContain("super.secret.buyer");
      const body = v.parse(
        WarehouseInspectResponseSchema,
        JSON.parse(response.html),
      );
      expect(body).toMatchObject({
        allocated_quantity: 1,
        checked_out_quantity: checkedOut,
        kind: "stock_item",
      });
      return body.allowed_events;
    };
    const events = await inspect(0);
    expect(events).not.toContain("release");
    expect(events).toContain("start_maintenance");
    const editForm = await room.app.get(
      `/admin/attendees/${buyer.attendeeId}/edit`,
    );
    const blockedEdit = await room.app.submitPage(
      editForm,
      `/admin/attendees/${buyer.attendeeId}`,
      { startDate: SUN },
    );
    expect(blockedEdit.status).toBe(200);
    expect(blockedEdit.html).toContain(t("error.stock_allocated"));
    await room.move(hold, "check_out");
    expect(await inspect(1)).toEqual([]);
  });
});
