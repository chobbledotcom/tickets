import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import { requireValue } from "#shared/required-value.ts";
import { createSessionApi } from "#test/blackbox/api.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { expectAbsentAll } from "#test/blackbox/record-pages.ts";
import {
  boxText,
  followed,
  followTo,
  READ_ONLY_ENV,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import {
  allocationConflict,
  hire,
  pressStock,
  SUN,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { expectStockReplay } from "#test/blackbox/stock/allocations/replay.ts";
import {
  HOLD_API,
  holdBody,
  placeHold,
  releaseHold,
} from "#test/blackbox/stock/holds.ts";
import {
  itemSnapshot,
  LIST,
  moveItem,
  PATH,
  readsItem,
} from "#test/blackbox/stock/items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { wrapDbClient } from "#test-utils/record-queries.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import { createTestManagerSession } from "#test-utils/session.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";

const saturday = "2026-12-19T10:00:00Z";
const review = "Review hold";
const create = "Place hold";
const release = "Release hold";

describeWithEnv("blackbox > hold forms", { db: true }, () => {
  it("refuses a hold after retirement or deletion between the two review reads", async () => {
    using _clock = new FakeTime(saturday);
    const room = await hire("Lighting hire");
    const item = await room.unit("FLOOD");
    const { app, api } = room;
    const page = await app.get(`${LIST}/${item.id}`);
    const snapshot = await itemSnapshot(api, item.id);
    const submit = async () => {
      const restore = wrapDbClient({
        batch: () => {},
        execute: () => null,
        takeBatch: ([first, second]) =>
          first && !second && readsItem(first.sql)
            ? Promise.resolve([snapshot])
            : null,
      });
      try {
        return await pressStock(app, page, review, {
          heldFor: "Sam",
          lastDay: SUN,
        });
      } finally {
        restore();
      }
    };
    expect((await moveItem(api, item.id, "retire", item.revision)).status).toBe(
      200,
    );
    const stale = await submit();
    expect(stale.status).toBe(409);
    expect(stale.html).toContain(t("stock.hold.error.stale"));
    expect(boxText(stale.html, "intent")).toBe("review");
    expect(boxText(stale.html, "heldFor")).toBe("Sam");
    const deleted = await api.del(`${PATH}/${item.id}`, {
      confirm_identifier: item.name,
    });
    expect(deleted.status).toBe(200);
    expect((await submit()).status).toBe(404);
  });

  it("reviews the lowest free quantity across the dates and checks it again at save", async () => {
    using _clock = new FakeTime(saturday);
    const room = await hire("Sound hire");
    const { app, api } = room;
    const batch = await room.bulk("FIVE-XLRS", 5);
    const path = `${LIST}/${batch.id}`;
    const booking = await room.book("Future use", SUN);
    await room.reserve(booking, batch, 3);
    const page = await app.get(path);
    const fields = { heldFor: "Alex & Pat", lastDay: SUN, quantity: "2" };
    expect(page.html).toContain("0 held. 5 free today.");
    const retry = await pressStock(app, page, review, {
      ...fields,
      quantity: "3",
    });
    expect(retry.status).toBe(409);
    expect(retry.html).toContain("Only 2 free on Sunday 20 December 2026.");
    expect(boxText(retry.html, "heldFor")).toBe(fields.heldFor);
    expect(boxText(retry.html, "lastDay")).toBe(SUN);
    const confirm = await pressStock(app, retry, review, { quantity: "2" });
    expect(confirm.status).toBe(200);
    expectIncludesAll(confirm.html, [
      "Alex &amp; Pat",
      "Hold ends after Sunday 20 December 2026.",
      "Fewest units left free on these days: 0.",
    ]);
    const competitor = await placeHold(api, batch, "Other hire", SUN);
    const blocked = await pressStock(app, confirm, create);
    expect(blocked.status).toBe(409);
    expect(blocked.html).toContain("Only 1 free on Sunday 20 December 2026.");
    expect(boxText(blocked.html, "quantity")).toBe("2");
    await releaseHold(api, competitor);
    const fresh = await pressStock(app, blocked, review);
    const submit = () => pressStock(app, fresh, create);
    const saved = await followed(app, await submit());
    const id = boxText(saved.html, "holdId");
    expectIncludesAll(saved.html, [
      `Hold ${id} placed.`,
      "2 held. 3 free today.",
    ]);
    expect(
      allocationConflict(await room.request(booking, batch)),
    ).toMatchObject({
      available: 0,
      code: "insufficient_quantity",
      conflict_day: SUN,
    });
    await expectStockReplay(
      room,
      submit,
      `You already placed hold ${id}. It ends after Sunday 20 December 2026.`,
    );
    await followTo(
      app,
      await pressStock(app, saved, release, { revision: "0" }),
      path,
      t("stock.allocation.error.invalid_request"),
      "error",
    );
    const released = await followTo(
      app,
      await pressStock(app, saved, release),
      path,
      `Hold ${id} released.`,
    );
    expect(released.html).toContain("0 held. 5 free today.");
    await followTo(
      app,
      await pressStock(app, saved, release),
      path,
      t("stock.hold.error.stale"),
      "error",
    );
    await expectStockReplay(
      room,
      submit,
      `You already placed hold ${id}. Someone released it.`,
    );
  });

  it("allows staff to place a unit hold and refuses scanners, including exact retries", async () => {
    using _clock = new FakeTime(saturday);
    const room = await hire("Stand hire");
    const unit = await room.unit("STAND");
    const path = `${LIST}/${unit.id}`;
    const staff = createApp(inProcess, await createTestManagerSession());
    const page = await staff.get(path);
    const fields = { heldFor: "Private Recipient", lastDay: SUN };
    for (const [invalid, message] of [
      [{ heldFor: "   " }, "stock.hold.error.name"],
      [{ quantity: "2" }, "stock.item.error.quantity_unit"],
      [{ lastDay: "2026-12-18" }, "stock.hold.error.date"],
      [{ quantity: "1x" }, "stock.kit.quantity_invalid"],
      [
        { heldFor: ["First", "Last"] },
        "stock.allocation.error.invalid_request",
      ],
      [{ unknown: "extra" }, "stock.allocation.error.invalid_request"],
    ] as const) {
      const answer = await pressStock(staff, page, review, {
        ...fields,
        ...invalid,
      });
      expect(answer.status).toBe(400);
      expect(answer.html).toContain(t(message));
    }
    const stale = await pressStock(staff, page, review, {
      ...fields,
      revision: "2",
    });
    expect(stale.status).toBe(409);
    expect(stale.html).toContain(t("stock.hold.error.stale"));
    const confirmed = await pressStock(staff, page, review, fields);
    const saved = await followed(
      staff,
      await pressStock(staff, confirmed, create),
    );
    expectIncludesAll(saved.html, [fields.heldFor, "1 held. 0 free today."]);
    expect(saved.html).not.toContain(review);
    const holdId = Number(boxText(saved.html, "holdId"));
    const scanner = createApp(
      inProcess,
      (await createTestScannerSession()).cookie,
    );
    const home = await scanner.get("/admin/stock/scanner");
    const csrfToken = requireValue(
      pageRoot(home)
        .querySelector('meta[name="csrf-token"]')
        ?.getAttribute("content"),
      "Missing scanner CSRF token",
    );
    const scannerApi = createSessionApi(
      inProcess,
      scanner.cookieHeader(),
      csrfToken,
    );
    const body = {
      ...holdBody(unit, fields.heldFor, SUN),
      idempotency_key: boxText(confirmed.html, "idempotencyKey"),
    };
    const denied = await scannerApi.post(HOLD_API, body);
    expect(denied.status).toBe(403);
    expect(JSON.stringify(denied.body)).not.toContain(fields.heldFor);
    expect(
      (
        await releaseHold(scannerApi, {
          id: holdId,
          revision: 1,
          stock_item_id: unit.id,
        })
      ).status,
    ).toBe(403);
    const inspect = await scanner.get(
      `/api/admin/warehouse/inspect?kind=stock_item&id=${unit.id}`,
    );
    expect(inspect.status).toBe(200);
    expect(inspect.html).not.toContain(fields.heldFor);
    expect((await scanner.get(path)).status).toBe(403);
    expect(
      (await pressStock(scanner, confirmed, create, { csrfToken })).status,
    ).toBe(403);
    expect(
      (await pressStock(scanner, saved, release, { csrfToken })).status,
    ).toBe(403);
    {
      using _readOnly = withEnv(READ_ONLY_ENV);
      expectAbsentAll((await staff.get(path)).html, [
        review,
        release,
        "Transfer to order",
      ]);
    }
    const owner = await room.app.get(path);
    expectIncludesAll(owner.html, [
      fields.heldFor,
      `transfer-hold?holdId=${holdId}`,
    ]);
    const details = await room.api.get(`${PATH}/${unit.id}`);
    expect(details.body).toMatchObject({ item: unit });
    expect(JSON.stringify(details.body)).not.toContain(fields.heldFor);
    const released = await followed(
      staff,
      await pressStock(staff, saved, release),
    );
    expect(released.html).toContain("0 held. 1 free today.");
    await toggleFeature(
      room.app,
      boxText(owner.html, "csrfToken"),
      "warehouse",
      false,
    );
    expect((await room.api.post(HOLD_API, body)).status).toBe(403);
  });

  it("refuses a new hold after midnight but recognises an earlier save", async () => {
    using clock = new FakeTime("2026-12-19T23:59:59.999Z");
    const room = await hire("Overnight hire");
    const item = await room.unit("LATE");
    const { app } = room;
    const path = `${LIST}/${item.id}`;
    const page = await app.get(path);
    const first = await pressStock(app, page, review, { heldFor: "First" });
    const pending = await pressStock(app, page, review, { heldFor: "Pending" });
    const submit = () => pressStock(app, first, create);
    const saved = await followed(app, await submit());
    const id = boxText(saved.html, "holdId");
    clock.tick(1);
    const refused = await pressStock(app, pending, create);
    expect(refused.status).toBe(400);
    expect(refused.html).toContain(t("stock.hold.error.invalid"));
    expect(boxText(refused.html, "heldFor")).toBe("Pending");
    await expectStockReplay(
      room,
      submit,
      `You already placed hold ${id}. It ended after Saturday 19 December 2026.`,
    );
    expect((await app.get(path)).html).toContain("0 held. 1 free today.");
  });
});
