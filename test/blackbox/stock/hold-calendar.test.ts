import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { stockHoldApi } from "#features/stock/api-schema.ts";
import { expectJson } from "#test/blackbox/api.ts";
import {
  HOLD_API,
  holdBody,
  placeHold,
  releaseHold,
} from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  changeItem,
  errorOf,
  itemRefusal,
  moveItem,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withSetting } from "#test-utils/settings.ts";

const saturday = "2026-10-24";
const sunday = "2026-10-25";
const monday = "2026-10-26";

const cables = async () => {
  const room = await stockRoom();
  const { api } = room;
  const item = await addBulkItem(room, { quantity: 5 });
  const path = `${PATH}/${item.id}`;
  const live = async () => (await api.get(`${path}/holds`)).body;
  const current = async () => savedItem(await api.get(path));
  const shortage = async (available: number, day: string) => {
    const body = holdBody(
      await current(),
      "Other group",
      "9999-12-30",
      available + 1,
    );
    const response = await api.post(HOLD_API, body);
    const conflict = expectJson(
      response,
      409,
      stockHoldApi.createConflictSchema,
    );
    expect(conflict).toMatchObject({
      available,
      code: "hold_unavailable",
      conflict_day: day,
    });
  };
  return { api, current, item, live, shortage };
};

describeWithEnv("Warehouse > batch holds", { db: true }, () => {
  it("frees only the shorter hold after a 25-hour last day", async () => {
    using clock = new FakeTime("2026-10-24T23:00:00Z");
    await withSetting({ timezone: "Europe/London" }, async () => {
      const { api, item, current, live, shortage } = await cables();
      const choir = await placeHold(api, item, "Choir", sunday, 2);
      const stage = await placeHold(api, item, "Stage", monday, 1);
      expect(await current()).toEqual({ ...item, status: "reserved" });
      expect(choir.first_day).toBe(sunday);
      clock.tick(25 * 3600 * 1000 - 1);
      await shortage(2, sunday);
      clock.tick(1);
      expect(await live()).toEqual({ holds: [stage] });
      await shortage(4, monday);
      expect((await releaseHold(api, choir)).status).toBe(409);
      expect((await placeHold(api, item, "School", monday, 4)).quantity).toBe(
        4,
      );
    });
  });

  it("keeps both holds through maintenance and releases only the selected one", async () => {
    using _clock = new FakeTime("2026-10-24T12:00:00Z");
    const { api, item, live, shortage } = await cables();
    const first = await placeHold(api, item, "Choir", sunday, 2);
    const second = await placeHold(api, item, "Stage", saturday, 1);
    const repair = savedItem(
      await moveItem(api, item.id, "start_maintenance", item.revision),
    );
    await shortage(0, saturday);
    const repaired = savedItem(
      await moveItem(api, item.id, "finish_maintenance", repair.revision),
    );
    expect(repaired.status).toBe("reserved");
    await shortage(2, saturday);
    expect((await releaseHold(api, second)).status).toBe(200);
    expect(await live()).toEqual({ holds: [first] });
    await shortage(3, saturday);
    expect(
      errorOf(await moveItem(api, item.id, "check_out", repaired.revision)),
    ).toEqual(itemRefusal("has_hold"));
  });

  it("allows stock edits down to the live total, never below it, even during repair", async () => {
    const { api, item, current } = await cables();
    await placeHold(api, item, "Choir", undefined, 2);
    const stage = await placeHold(api, item, "Stage", undefined, 1);
    const resize = (quantity: number, revision: number) =>
      changeItem(api, item.id, { quantity, revision });
    const raised = savedItem(await resize(7, item.revision));
    const repair = savedItem(
      await moveItem(api, item.id, "start_maintenance", raised.revision),
    );
    expect(errorOf(await resize(2, repair.revision))).toEqual(
      itemRefusal("has_hold"),
    );
    const reduced = savedItem(await resize(3, repair.revision));
    expect(reduced.quantity).toBe(3);
    await releaseHold(api, stage);
    expect((await resize(2, reduced.revision)).status).toBe(200);
    expect(await current()).toMatchObject({
      quantity: 2,
      status: "maintenance",
    });
  });

  it("awards the last cable once and preserves all five on the shelf", async () => {
    const { api, item, current, live } = await cables();
    await placeHold(api, item, "Choir", undefined, 4);
    const requests = ["Stage", "School"].map((name) =>
      holdBody(item, name, undefined, 1),
    );
    const results = await Promise.all(
      requests.map((body) => api.post(HOLD_API, body)),
    );
    expect(results.map((result) => result.status).toSorted()).toEqual([
      201, 409,
    ]);
    expect(await current()).toEqual({ ...item, status: "reserved" });
    expect(await live()).toMatchObject({
      holds: expect.arrayContaining([
        expect.objectContaining({ held_for: "Choir", quantity: 4 }),
        expect.objectContaining({ quantity: 1 }),
      ]),
    });
  });

  it("serialises a reduction against a claim for the remaining units", async () => {
    const { api, item, current, live } = await cables();
    const first = await placeHold(api, item, "Choir", undefined, 2);
    const [resize, claim] = await Promise.all([
      changeItem(api, item.id, { quantity: 3, revision: item.revision }),
      api.post(HOLD_API, holdBody(item, "Stage", undefined, 3)),
    ]);
    if (resize.status === 200) {
      expect(claim).toMatchObject({ body: { code: "stale" }, status: 409 });
      expect(await live()).toEqual({ holds: [first] });
      expect((await current()).quantity).toBe(3);
    } else {
      expect(errorOf(resize)).toEqual(itemRefusal("has_hold"));
      expect(claim).toMatchObject({
        body: { hold: { quantity: 3 } },
        status: 201,
      });
      expect((await current()).quantity).toBe(5);
    }
  });
});
