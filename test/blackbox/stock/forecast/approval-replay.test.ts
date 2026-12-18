import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import { requireValue } from "#shared/required-value.ts";
import { activityLogEntries } from "#test/blackbox/record-pages.ts";
import { followTo } from "#test/blackbox/settings.ts";
import {
  addPool,
  FORECAST_PAGE,
  hire,
  linkPoolListing,
  SAT,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { expectStockReplay } from "#test/blackbox/stock/allocations/replay.ts";
import { addBulkItem } from "#test/blackbox/stock/items.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("blackbox > Forecast approval receipt", { db: true }, () => {
  it("reports both current statuses when a colleague cancels one reservation", async () => {
    using _time = new FakeTime("2026-12-17T10:00:00Z");
    const room = await hire("Folding chairs");
    const { app, api } = room;
    const pool = await addPool(api, "Chairs");
    await addBulkItem(room, { pool_id: pool.id, quantity: 6 });
    await linkPoolListing(api, pool.id, room.daily.id, 3);
    await room.order("Alice", SAT);
    const bob = await room.book("Bob", SAT);
    const page = await app.get(`${FORECAST_PAGE}?from=${SAT}&to=${SAT}`);
    const approve = () => app.submitPage(page, `${FORECAST_PAGE}/approve`);
    await followTo(
      app,
      await approve(),
      FORECAST_PAGE,
      t("stock.plan.success.approved"),
    );
    const rows = await room.list();
    expect(rows.map((row) => row.status)).toEqual(["reserved", "reserved"]);
    const approvals = (await activityLogEntries(app)).filter((message) =>
      message.startsWith("Approved warehouse plan"),
    );
    expect(approvals).toHaveLength(2);
    await expectStockReplay(
      room,
      approve,
      "This plan was approved earlier. No new stock was reserved. Current assignments: Reserved (2). Check the Stock tab on each order.",
    );
    const reservation = requireValue(
      rows.find((row) => row.listing_attendee_id === bob.listingAttendeeId),
      "Expected a reservation for Bob",
    );
    await room.move(reservation, "cancel");
    await expectStockReplay(
      room,
      approve,
      "This plan was approved earlier. No new stock was reserved. Current assignments: Reserved (1), Cancelled (1). Check the Stock tab on each order.",
    );
  });
});
