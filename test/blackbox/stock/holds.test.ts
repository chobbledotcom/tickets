import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { stockHoldApi } from "#shared/admin-api-stock-holds.ts";
import { requireValue } from "#shared/required-value.ts";
import { expectAbsentAll } from "#test/blackbox/record-pages.ts";
import { activityLog } from "#test/blackbox/settings.ts";
import {
  hire,
  linkItemListing,
  SAT,
  SUN,
  wireAnswer,
} from "#test/blackbox/stock/allocations/helpers.ts";
import {
  expectSaturdayShortage,
  HOLD_API,
  holdBody,
  placeHold,
  releaseHold,
} from "#test/blackbox/stock/holds.ts";
import { LIST } from "#test/blackbox/stock/items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withSetting } from "#test-utils/settings.ts";

const saturday = "2026-12-19T10:00:00Z";
const release = "Release hold";

describeWithEnv("blackbox > stock holds", { db: true }, () => {
  it("counts only live quantities at local midnight across the spring clock change", async () => {
    using clock = new FakeTime("2026-03-28T23:59:59.999Z");
    const room = await hire("Weekend leads");
    const { app, api } = room;
    const cables = await room.bulk("FIVE", 5);
    const path = `${LIST}/${cables.id}`;
    await withSetting({ timezone: "Europe/London" }, async () => {
      const body = holdBody(cables, "Alice", "2026-03-29", 2);
      const alice = wireAnswer(
        await api.post(HOLD_API, body),
        stockHoldApi.createResponseSchema,
        201,
      );
      const bob = await placeHold(api, cables, "Bob", "2026-03-28");
      expect(alice.hold.first_day).toBe("2026-03-28");
      expectIncludesAll((await app.get(path)).html, [
        "3 held. 2 free today.",
        "The next hold ends after Saturday 28 March 2026.",
        "Alice",
        "Bob",
        `transfer-hold?holdId=${bob.id}`,
        `transfer-hold?holdId=${alice.hold.id}`,
      ]);
      clock.tick(1);
      const sunday = await app.get(path);
      expectIncludesAll(sunday.html, ["2 held. 3 free today.", "Alice"]);
      expect(sunday.html).not.toContain("Bob");
      expect((await releaseHold(api, bob)).body).toMatchObject({
        code: "stale",
      });
      clock.tick(23 * 3600 * 1000 - 1);
      expect((await app.get(path)).html).toContain("2 held. 3 free today.");
      clock.tick(1);
      const monday = await app.get(path);
      expect(monday.html).toContain("0 held. 5 free today.");
      expectAbsentAll(monday.html, ["Alice", release]);
      expect(await api.post(HOLD_API, body)).toEqual({
        body: { hold: alice.hold, replayed: true },
        status: 200,
      });
      expect(
        (await placeHold(api, cables, "Cara", "2026-03-30", 5)).first_day,
      ).toBe("2026-03-30");
    });
  });

  it("replays the same hold after release without creating a second claim", async () => {
    using _clock = new FakeTime(saturday);
    const room = await hire("Hold requests");
    const { api, app } = room;
    const cables = await room.bulk("HOLD-API", 5);
    const other = await room.unit("OTHER");
    const body = holdBody(cables, "  Ada Doe  ", SUN, 2);
    const submit = () => api.post(HOLD_API, body);
    const [first, retry] = (await Promise.all([submit(), submit()])).toSorted(
      (a, b) => b.status - a.status,
    );
    const created = wireAnswer(
      requireValue(first, "Missing first request"),
      stockHoldApi.createResponseSchema,
      201,
    );
    const { hold } = created;
    expect(created.replayed).toBe(false);
    expect(hold).toEqual({
      allocation_id: null,
      first_day: SAT,
      held_for: "Ada Doe",
      id: hold.id,
      last_day: SUN,
      outcome: "open",
      quantity: 2,
      revision: 1,
      stock_item_id: cables.id,
    });
    expect(retry).toEqual({ body: { hold, replayed: true }, status: 200 });
    for (const changed of [
      { held_for: "Different" },
      { stock_item_id: other.id },
      { quantity: 3 },
      { last_day: SAT },
    ]) {
      const answer = await api.post(HOLD_API, { ...body, ...changed });
      expect(
        wireAnswer(answer, stockHoldApi.createConflictSchema, 409).code,
      ).toBe("idempotency_conflict");
    }
    for (const wrong of [{ revision: 2 }, { stock_item_id: other.id }]) {
      const answer = await releaseHold(api, { ...hold, ...wrong });
      expect(
        wireAnswer(answer, stockHoldApi.custom.release.conflictSchema, 409)
          .code,
      ).toBe("stale");
    }
    const second = await placeHold(api, cables, "Ben", SAT, 3);
    expect((await app.get(`${LIST}/${cables.id}`)).html).toContain(
      "5 held. 0 free today.",
    );
    const released = wireAnswer(
      await releaseHold(api, hold),
      stockHoldApi.custom.release.responseSchema,
    );
    expect(released.hold).toEqual({
      ...hold,
      outcome: "released",
      revision: 2,
    });
    expect((await releaseHold(api, released.hold)).status).toBe(409);
    expect(await submit()).toEqual({
      body: { ...released, replayed: true },
      status: 200,
    });
    const left = await app.get(`${LIST}/${cables.id}`);
    expectIncludesAll(left.html, [
      "3 held. 2 free today.",
      "Ben",
      `transfer-hold?holdId=${second.id}`,
    ]);
    expect(left.html).not.toContain("Ada Doe");
    expect(await room.current(cables)).toEqual(cables);
    expect(await room.list()).toEqual([]);
    expect(await activityLog(app)).not.toContain("Ada Doe");
  });

  it("rejects malformed, stale, expired and excess requests without consuming a key", async () => {
    using _clock = new FakeTime(saturday);
    const room = await hire("Hold validation");
    const unit = await room.unit("SOLO");
    const { api } = room;
    const body = holdBody(unit, "Avery", SAT);
    for (const invalid of [
      { held_for: " \t" },
      { held_for: null },
      { idempotency_key: "wrong id" },
      { last_day: "2026-02-29" },
      { last_day: "9999-12-31" },
      { last_day: "2026-12-18" },
      { quantity: 0 },
      { quantity: 1.25 },
      { quantity: "1" },
      { quantity: 10001 },
      { revision: undefined },
      { stock_item_id: 999999 },
      { first_day: SAT },
    ]) {
      expect((await api.post(HOLD_API, { ...body, ...invalid })).status).toBe(
        400,
      );
    }
    const stale = await api.post(HOLD_API, { ...body, revision: 2 });
    expect(wireAnswer(stale, stockHoldApi.createConflictSchema, 409).code).toBe(
      "stale",
    );
    const tooMany = await api.post(HOLD_API, { ...body, quantity: 2 });
    expect(
      wireAnswer(tooMany, stockHoldApi.createConflictSchema, 409),
    ).toMatchObject({
      available: 1,
      code: "hold_unavailable",
      conflict_day: SAT,
    });
    const { hold } = wireAnswer(
      await api.post(HOLD_API, body),
      stockHoldApi.createResponseSchema,
      201,
    );
    const target = `${HOLD_API}/${hold.id}/release`;
    for (const invalid of [
      { revision: "1" },
      { stock_item_id: undefined },
      { quantity: 1 },
    ]) {
      expect(
        (
          await api.post(target, {
            revision: 1,
            stock_item_id: unit.id,
            ...invalid,
          })
        ).status,
      ).toBe(400);
    }
    expect((await releaseHold(api, hold)).body).toMatchObject({
      hold: { outcome: "released" },
    });
  });

  it("commits only one competing hold for the last cable and keeps private names out of demand", async () => {
    using _clock = new FakeTime(saturday);
    const room = await hire("One lead");
    const batch = await room.bulk("LAST-LEAD", 2);
    await linkItemListing(room.api, batch.id, room.daily.id, 1);
    await room.book("Customer", SAT);
    await placeHold(room.api, batch, "First recipient", SUN);
    const answers = await Promise.all(
      ["Racer A", "Racer B"].map((name) =>
        room.api.post(HOLD_API, holdBody(batch, name, SAT)),
      ),
    );
    const won = requireValue(
      answers.find((a) => a.status === 201),
      "Missing winner",
    );
    const lost = requireValue(
      answers.find((a) => a.status === 409),
      "Missing refusal",
    );
    const { hold } = wireAnswer(won, stockHoldApi.createResponseSchema, 201);
    expect(
      wireAnswer(lost, stockHoldApi.createConflictSchema, 409),
    ).toMatchObject({
      available: 0,
      code: "hold_unavailable",
      conflict_day: SAT,
    });
    const page = await room.app.get(`${LIST}/${batch.id}`);
    expectIncludesAll(page.html, [hold.held_for, "2 held. 0 free today."]);
    const forecast = await expectSaturdayShortage(room.api);
    expectAbsentAll(JSON.stringify(forecast), [
      "First recipient",
      hold.held_for,
    ]);
    expect((await releaseHold(room.api, hold)).status).toBe(200);
    expect((await room.app.get(`${LIST}/${batch.id}`)).html).toContain(
      "1 held. 1 free today.",
    );
  });
});
