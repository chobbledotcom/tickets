import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import { createSessionApi, expectApiError } from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { boxText, formToken } from "#test/blackbox/settings.ts";
import {
  ALLOC_PATH,
  allocationConflict,
  deliveryRoom,
  hire,
  SAT,
  SUN,
  today,
} from "#test/blackbox/stock/allocations/helpers.ts";
import {
  confirmLoss,
  previewLoss,
} from "#test/blackbox/stock/allocations/loss.ts";
import { placeHold, releaseHold } from "#test/blackbox/stock/holds.ts";
import { historyOf } from "#test/blackbox/stock/items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { writeBeforeTransaction } from "#test-utils/db-helpers/stub-transaction.ts";

const report = (revision: number, preview_token: string) => ({
  event: "mark_lost",
  preview_token,
  revision,
});

describeWithEnv("blackbox > stock loss reviews", { db: true }, () => {
  it("requires a separate review for this allocation and a permitted role for both requests", async () => {
    const room = await deliveryRoom("Lighting hire", "Studio van");
    const { api, app } = room;
    const first = await room.unit("LAMP-1");
    const order = await room.book("Lighting desk", today());
    const out = await room.checkOut(order, first);
    const other = await room.checkOut(order, await room.unit("LAMP-2"));
    const url = `${ALLOC_PATH}/${out.id}`;
    const post = (body: unknown) => api.post(`${url}/transition`, body);
    const { revision } = out;
    expect((await post({ event: "mark_lost", revision })).status).toBe(400);
    expect((await post(report(revision, "  "))).status).toBe(400);
    expectApiError(
      await api.get(`${ALLOC_PATH}/999999/loss-preview`),
      404,
      "Allocation not found",
    );
    const before = await historyOf(app, first.id);
    const foreign = await previewLoss(api, other);
    expect(
      allocationConflict(await post(report(revision, foreign.preview_token)))
        .code,
    ).toBe("loss_preview_changed");
    const preview = await previewLoss(api, out);
    const command = report(revision, preview.preview_token);
    const agent = createSessionApi(
      inProcess,
      room.driver.cookieHeader(),
      await formToken(app),
    );
    expectApiError(await agent.get(`${url}/loss-preview`), 403, "Forbidden");
    expectApiError(
      await agent.post(`${url}/transition`, command),
      403,
      "Forbidden",
    );
    for (const event of ["check_out", "cancel", "return"]) {
      expect((await post({ ...command, event })).status).toBe(400);
    }
    expect(
      allocationConflict(await post({ ...command, revision: revision + 1 }))
        .code,
    ).toBe("stale");
    expect(await api.get(url)).toEqual({
      body: { allocation: out },
      status: 200,
    });
    expect(await historyOf(app, first.id)).toEqual(before);
    expect((await confirmLoss(api, preview)).allocation.status).toBe("lost");
    expect(await historyOf(app, first.id)).toEqual([
      ["Status changed", "Checked out", "Missing"],
      ...before,
    ]);
    expect(allocationConflict(await api.get(`${url}/loss-preview`)).code).toBe(
      "refused",
    );
  });

  it("binds a batch loss to live holds and distinguishes past and undated orders", async () => {
    using _clock = new FakeTime("2026-12-16T10:00:00.000Z");
    const room = await hire("Cable hire");
    const { api, app } = room;
    const cables = await room.bulk("CABLES", 5);
    const out = await room.checkOut(
      await room.book("Current", today()),
      cables,
      3,
    );
    const past = await room.reserve(
      await room.book("Earlier", "2026-12-14"),
      cables,
      2,
    );
    const next = await room.reserve(await room.book("Later", SAT), cables, 2);
    const open = await room.reserve(
      await room.book("No date", room.listing),
      cables,
    );
    const without = await previewLoss(api, out);
    const recipient = "Private lease";
    const held = await placeHold(api, cables, recipient, SAT, 1);
    const post = (token: string) =>
      api.post(
        `${ALLOC_PATH}/${out.id}/transition`,
        report(out.revision, token),
      );
    const stale = async (token: string) => {
      expect(allocationConflict(await post(token)).code).toBe(
        "loss_preview_changed",
      );
      expect((await room.current(cables)).quantity).toBe(5);
    };
    await stale(without.preview_token);
    const preview = await previewLoss(api, out);
    expect(JSON.stringify(preview)).not.toContain(recipient);
    expect(preview).toEqual({
      affected_holds: [
        {
          first_day: today(),
          id: held.id,
          last_day: SAT,
          quantity: 1,
          revision: held.revision,
        },
      ],
      affected_orders: [
        {
          id: next.id,
          quantity: 2,
          status: "reserved",
          window: { end_day: SUN, start_day: SAT },
        },
      ],
      affected_ranges: [
        {
          after_shortage: 2,
          before_shortage: 0,
          demand: 4,
          end_day: SUN,
          start_day: SAT,
        },
      ],
      after_supply: 2,
      allocation_id: out.id,
      before_supply: 5,
      lost_quantity: 3,
      past_orders: [
        {
          id: past.id,
          quantity: 2,
          status: "reserved",
          window: { end_day: "2026-12-15", start_day: "2026-12-14" },
        },
      ],
      preview_token: preview.preview_token,
      revision: out.revision,
      sku: cables.sku,
      stock_item_id: cables.id,
      undated_orders: [
        { id: open.id, quantity: 1, status: "reserved", window: null },
      ],
    });
    const page = await app.get(`/admin/stock/allocations/${out.id}/mark-lost`);
    expect(boxText(page.html, "previewToken")).toBe(preview.preview_token);
    expectIncludesAll(page.html, [
      t("stock.allocation.mark_lost_affected_holds"),
      t("stock.allocation.mark_lost_hold", {
        first: "Wednesday 16 December 2026",
        id: held.id,
        last: "Saturday 19 December 2026",
        quantity: 1,
      }),
      t("stock.allocation.mark_lost_undated"),
      "No date",
      "Earlier",
      "Later",
    ]);
    expect((await releaseHold(api, held)).status).toBe(200);
    const replacement = await placeHold(api, cables, "Different order", SAT, 1);
    await stale(preview.preview_token);
    const fresh = await previewLoss(api, out);
    expect(fresh.affected_holds.map((hold) => hold.id)).toEqual([
      replacement.id,
    ]);
    expect((await confirmLoss(api, fresh)).warnings).toEqual([
      { affected_count: 2, kind: "bulk_future_shortage", sku: cables.sku },
    ]);
    expect(allocationConflict(await post(fresh.preview_token)).code).toBe(
      "stale",
    );
    expect((await room.current(cables)).quantity).toBe(2);
    expect((await releaseHold(api, replacement)).status).toBe(200);
  });

  it("checks Warehouse again before the loss can change the item", async () => {
    const room = await hire("Depot hire");
    const item = await room.unit("DEPOT");
    const out = await room.checkOut(await room.book("Desk", today()), item);
    const preview = await previewLoss(room.api, out);
    await room.move(out, "return");
    using _switch = writeBeforeTransaction(
      sql`UPDATE settings SET value = '{}' WHERE key = 'enabled_features'`,
    );
    const refused = await room.api.post(
      `${ALLOC_PATH}/${out.id}/transition`,
      report(out.revision, preview.preview_token),
    );
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: "warehouse_disabled" });
  });

  it("allows exactly one effect when a loss and a return race", async () => {
    const room = await hire("Race hire");
    const batch = await room.bulk("RACE", 5);
    const out = await room.checkOut(await room.book("Race", today()), batch, 2);
    const preview = await previewLoss(room.api, out);
    const [loss, returned] = await Promise.all([
      room.api.post(
        `${ALLOC_PATH}/${out.id}/transition`,
        report(out.revision, preview.preview_token),
      ),
      room.transition(out, "return"),
    ]);
    expect([loss.status, returned.status].toSorted()).toEqual([200, 409]);
    expect(allocationConflict(loss.status === 200 ? returned : loss).code).toBe(
      "stale",
    );
    expect((await room.current(batch)).quantity).toBe(
      loss.status === 200 ? 3 : 5,
    );
    expect((await room.list()).map((allocation) => allocation.status)).toEqual([
      loss.status === 200 ? "lost" : "returned",
    ]);
  });
});
