import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import type * as v from "valibot";
import { byId, requiredMapValue } from "#fp";
import { reservationApi } from "#shared/stock/reservation-wire.ts";
import {
  bookingRequest,
  conflict,
  deskBooking,
  holdRef,
  list,
  path,
  reviewed,
  saved,
} from "#test/blackbox/admin-api/stock-reservations.ts";
import { type Answer, type Api, expectJson } from "#test/blackbox/api.ts";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import {
  disableBeforeWrite,
  placeHold,
  releaseHold,
} from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  attach,
  bookTwoDates,
  itemBody,
  listedItems,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { addLocation, listed } from "#test/blackbox/stock/locations.ts";
import { unitBooking } from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";

type Reservations = v.InferOutput<
  typeof reservationApi.reserve.responseSchema
>["reservations"];

const handover = `${path}/handover`;
const reserve = async (api: Api, body: object) =>
  saved(await api.post(path, await reviewed(api, body)));

const prepare = async (
  api: Api,
  {
    attendee_id,
    listing_attendee_id,
  }: {
    attendee_id: number;
    listing_attendee_id: number;
  },
  rows: Reservations,
) => {
  const items = byId(await listedItems(api));
  const targets = rows.map(({ id, revision, stock_item_id }) => ({
    item_revision: requiredMapValue(items, stock_item_id).revision,
    reservation_id: id,
    revision,
  }));
  const send = (edit: object = {}) =>
    api.post(handover, {
      action: "check_out",
      attendee_id,
      listing_attendee_id,
      targets,
      ...edit,
    });
  return { items, send, targets };
};

const changed = (
  answer: Answer,
  rows: Reservations,
  status: "checked_out" | "returned",
  warnings: string[] = [],
) => {
  const response = expectJson(
    answer,
    200,
    reservationApi.handover.responseSchema,
  );
  const reservations = rows.map((row) => ({
    ...row,
    revision: row.revision + 1,
    status,
  }));
  expect(response).toEqual({ reservations, warnings });
  return response.reservations;
};

describeWithEnv("Warehouse handover API", { db: true, triggers: true }, () => {
  it("checks out a free unit only with the key for direct checkout", async () => {
    const { api, id, unit } = await unitBooking();
    const body = await bookingRequest(api, id, unit.id);
    const request = await reviewed(api, { ...body, checkout: true });
    const changedIntent = { ...body, review_key: request.review_key };
    expect(conflict(await api.post(path, changedIntent))).toEqual([]);
    const rows = saved(await api.post(path, request));
    expect(rows).toMatchObject([
      { quantity: 1, status: "checked_out", stock_item_id: unit.id },
    ]);
    expect(savedItem(await api.get(`${PATH}/${unit.id}`)).status).toBe(
      "checked_out",
    );
    expect(conflict(await api.post(path, request))).toEqual(rows);
  });

  it("checks the combined early quantity and returns three cables to an overloaded shelf once", async () => {
    using _clock = new FakeTime("2027-01-01T12:00:00Z");
    const room = await stockRoom();
    const { api } = room;
    const shelf = await addLocation(api, ["shelf", "S"], { max_weight_g: 200 });
    const cables = await addBulkItem(room, {
      location_id: shelf.id,
      quantity: 3,
      weight_g: 100,
    });
    const daily = await addDailyRig(api, "Camp");
    const id = await bookTwoDates(api, daily.id);
    const hold = await placeHold(api, cables, "Band", "2027-01-01", 1);
    const body = await bookingRequest(api, id, cables.id);
    const rows = [
      ...(await reserve(api, body)),
      ...(await reserve(api, { ...body, quantity: 2 })),
    ];
    const blocked = await prepare(api, body, rows);
    expect(conflict(await blocked.send())).toEqual(rows);
    expect((await releaseHold(api, hold)).status).toBe(200);
    const { send, items } = await prepare(api, body, rows);
    const out = changed(await send(), rows, "checked_out");
    const batch = requiredMapValue(items, cables.id);
    const current = async () =>
      savedItem(await api.get(`${PATH}/${cables.id}`));
    expect(await current()).toEqual({ ...batch, revision: batch.revision + 1 });
    const capacity = async () =>
      requiredMapValue(byId(await listed(api)), shelf.id).capacity.weight_g;
    expect(await capacity()).toMatchObject({ overloaded: false, used: 0 });
    const back = await prepare(api, body, out);
    const targets = back.targets.map((target) => ({
      ...target,
      destination: [shelf.id, shelf.path],
    }));
    const giveBack = () => back.send({ action: "return", targets });
    const returned = changed(await giveBack(), out, "returned", [shelf.path]);
    expect(conflict(await giveBack())).toEqual(returned);
    expect(await current()).toEqual({ ...batch, revision: batch.revision + 2 });
    expect(await capacity()).toMatchObject({ overloaded: true, used: 300 });
  });

  it("checks every unit and batch before any change and shows only the requested booking line", async () => {
    const room = await stockRoom();
    const { api, bin, listing } = room;
    const unit = await addItem(api, itemBody(room));
    const cables = await addBulkItem(room);
    await attach(api, unit, cables, 3);
    const id = await addBooking(api, listing, { name: "Crew" });
    const body = await bookingRequest(api, id, unit.id, 1, true);
    const rows = await reserve(api, body);
    const { items, send, targets } = await prepare(api, body, rows);
    const [first, second] = targets;
    const other = await addBooking(api, listing, { name: "Other" });
    expect(conflict(await send({ attendee_id: other }))).toEqual([]);
    for (const last of [
      first,
      { ...second, reservation_id: 999 },
      { ...second, revision: 2 },
      { ...second, item_revision: second!.item_revision - 1 },
    ]) {
      expect(conflict(await send({ targets: [first, last] }))).toEqual(rows);
    }
    expect(byId(await listedItems(api))).toEqual(items);
    const out = changed(await send(), rows, "checked_out");
    expect(conflict(await send())).toEqual(out);
    const back = await prepare(api, body, out);
    expect(requiredMapValue(back.items, unit.id).status).toBe("checked_out");
    const otherBin = await addLocation(api, ["bin", "B2"]);
    const move = [otherBin.id, otherBin.path];
    const giveBack = (destination: unknown) =>
      back.send({
        action: "return",
        targets: [
          { ...back.targets[0], destination: move },
          { ...back.targets[1], destination },
        ],
      });
    expect((await giveBack(undefined)).status).toBe(400);
    for (const invalid of [move, [bin.id, "Stale"]]) {
      expect(conflict(await giveBack(invalid))).toEqual(out);
    }
    expect(byId(await listedItems(api))).toEqual(back.items);
    const returned = changed(
      await giveBack([bin.id, bin.path]),
      out,
      "returned",
    );
    expect((await list(api, id)).reservations).toEqual(returned);
    expect(savedItem(await api.get(`${PATH}/${unit.id}`))).toMatchObject({
      location_id: otherBin.id,
      status: "available",
    });
  });

  it("binds direct checkout to the review of the hold and all required parts", async () => {
    const { api, body, id, parent, part } = await deskBooking();
    const hold = await placeHold(api, parent, "Crew", undefined, body.quantity);
    const request = await reviewed(api, {
      ...body,
      checkout: true,
      hold: holdRef(hold),
    });
    expect(
      conflict(await api.post(path, { ...request, checkout: false })),
    ).toEqual([]);
    const rows = saved(await api.post(path, request));
    expect(rows).toMatchObject([
      { quantity: 1, status: "checked_out", stock_item_id: parent.id },
      { quantity: 2, status: "checked_out", stock_item_id: part.id },
    ]);
    expect(conflict(await api.post(path, request))).toEqual(rows);
    expect((await list(api, id)).reservations).toEqual(rows);
    expect((await api.get(`${PATH}/${parent.id}/holds`)).body).toEqual({
      holds: [],
    });
  });

  it("refuses loss, malformed targets and a warehouse switch under the write lock", async () => {
    const { api, bin, id, unit } = await unitBooking();
    const body = await bookingRequest(api, id, unit.id);
    const rows = await reserve(api, body);
    const { send, targets } = await prepare(api, body, rows);
    const [target] = targets;
    for (const edit of [
      { action: "lost" },
      { action: "return" },
      { status: "checked_out" },
      { targets: [] },
      { targets: Array.from({ length: 101 }, () => target) },
      { targets: [{ ...target, quantity: 1 }] },
      { targets: [{ ...target, item_revision: undefined }] },
      { targets: [{ ...target, item_revision: "2" }] },
      { targets: [{ ...target, destination: [bin.id, bin.path] }] },
    ]) {
      expect((await send(edit)).status).toBe(400);
    }
    for (const destination of [[], [0, "B1"], [1, ""], [1, "B1", 2]]) {
      const edit = { action: "return", targets: [{ ...target, destination }] };
      expect((await send(edit)).status).toBe(400);
    }
    expect((await list(api, id)).reservations).toEqual(rows);
    using _off = disableBeforeWrite();
    expect((await send()).status).toBe(403);
  });
});
