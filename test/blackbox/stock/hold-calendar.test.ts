import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import { followTo, formToken, toggleFeature } from "#test/blackbox/settings.ts";
import { SAT, SUN } from "#test/blackbox/stock/allocations/helpers.ts";
import { heldCables } from "#test/blackbox/stock/hold-calendar.ts";
import { HOLD_API, holdBody, placeHold } from "#test/blackbox/stock/holds.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const FEATURE = "/admin/features/warehouse";

describeWithEnv("Warehouse > open holds", { db: true }, () => {
  it("reports the lowest free quantity and its day across holds and orders", async () => {
    using _clock = new FakeTime("2026-12-18T10:00:00Z");
    const { item, room } = await heldCables();
    const order = await room.book("Weekend", SUN);
    await room.reserve(order, item, 4);

    const refused = await room.api.post(
      HOLD_API,
      holdBody(item, "Second customer", SUN, 4),
    );
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      available: 1,
      code: "hold_unavailable",
      conflict_day: SUN,
    });
    const last = await placeHold(room.api, item, "Second customer", SUN);
    expect(last.quantity).toBe(1);
    expect((await room.current(item)).quantity).toBe(5);
  });

  it("keeps the original hold but refuses another during maintenance", async () => {
    using _clock = new FakeTime("2026-12-19T10:00:00Z");
    const { item, placed, room, place } = await heldCables();
    const unavailable = await room.itemEvent(item, "start_maintenance");
    const refused = await room.api.post(
      HOLD_API,
      holdBody(unavailable, "New customer", SUN),
    );
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      available: 0,
      code: "hold_unavailable",
      conflict_day: SAT,
    });
    expect((await place()).body).toEqual({ ...placed, replayed: true });
    const back = await room.itemEvent(item, "finish_maintenance");
    const remaining = await placeHold(room.api, back, "New customer", SAT, 3);
    expect(remaining.quantity).toBe(3);
  });

  it("blocks disable through the last day, then allows it without a release", async () => {
    using clock = new FakeTime("2026-12-19T23:59:50Z");
    const { command, place, room } = await heldCables();
    const { app } = room;
    const token = await formToken(app);
    const disable = () => toggleFeature(app, token, "warehouse", false);
    const blocked = await followTo(
      app,
      await disable(),
      FEATURE,
      t("features.warehouse.in_use_help"),
      "error",
    );
    expect(blocked.html).toContain(
      t("features.warehouse.active_holds", { count: 1 }),
    );
    expect(blocked.html).not.toContain(
      t("features.warehouse.active_orders_heading"),
    );
    expect(blocked.html).not.toContain(command.held_for);
    clock.tick(10_000);
    await followTo(
      app,
      await disable(),
      FEATURE,
      t("features.disabled_success", { feature: t("features.warehouse.name") }),
    );
    expect((await place()).status).toBe(403);
  });
});
