import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { serviceWriteFailure } from "#features/admin/api-servicing-failure.ts";
import { serviceExamples } from "#shared/admin-api-example/service-fixtures.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { type Api, expectApiError, expectJson } from "#test/blackbox/api.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import { openSessionApi } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const EVENTS = "/api/admin/service-events";
const COSTS = "/api/admin/service-costs";
const events = ADMIN_API_RESOURCES["service-events"];
const costs = ADMIN_API_RESOURCES["service-costs"];

const getEvent = async (api: Api, id: number) =>
  expectJson(await api.get(`${EVENTS}/${id}`), 200, events.singleSchema).event;

const dailyRoom = (api: Api) =>
  addListing(api, { listing_type: "daily", max_attendees: 2, name: "Gallery" });

it("does not expose an unexpected ledger error as an input refusal", () => {
  const error = new Error("Private ledger details");
  expect(() => serviceWriteFailure(error)).toThrow(error.message);
});

describeWithEnv("Admin API service events", { db: true }, () => {
  it("keeps the job date but not the daily range after a switch to standard", async () => {
    const { api } = await openShop();
    const { id } = await dailyRoom(api);
    const hold = { listing_id: id, quantity: 1 };
    const date = "2099-05-03";
    const { event } = expectJson(
      await api.post(EVENTS, { date, days: 5, holds: [hold], name: "Repairs" }),
      201,
      events.singleSchema,
    );
    expect(event.days).toBe(5);
    const change = await api.put(`/api/admin/listings/${id}`, {
      listing_type: "standard",
    });
    expect(change.status).toBe(200);
    expect(await getEvent(api, event.id)).toMatchObject({
      date,
      days: 1,
      holds: [{ ...hold, date: null, days: 1 }],
    });
  });

  it("keeps dated holds on an edit and releases them only with a current revision and an explicit zero", async () => {
    const { api, app } = await openShop();
    const session = await openSessionApi(app);
    const { id } = await dailyRoom(api);
    const hold = { listing_id: id, quantity: 2 };
    const span = { date: "2099-03-03", days: 3 };
    const body = { ...span, holds: [hold], name: "Painting" };
    const { event } = expectJson(
      await api.post(EVENTS, body),
      201,
      events.singleSchema,
    );
    expect(event).toEqual({
      ...body,
      costs: [],
      holds: [{ ...hold, ...span }],
      id: event.id,
      revision: event.revision,
    });
    const path = `${EVENTS}/${event.id}`;
    const edit = { ...body, name: "Roof", revision: event.revision };
    const onePlace = { ...hold, quantity: 1 };
    expect((await api.get(path)).body).toEqual({ event });
    expectApiError(
      await api.post(EVENTS, {
        ...body,
        date: "2099-03-07",
        holds: [onePlace, onePlace],
      }),
      400,
      "Enter one quantity for each held listing. Enter 0 to release a hold.",
    );
    for (const bad of [
      { ...body, date: null },
      { ...body, date: "2099-02-30" },
      { ...body, days: 0 },
      { ...body, days: 91 },
      { ...body, holds: [{ listing_id: 999999, quantity: 1 }] },
      { ...body, holds: [{ ...hold, quantity: 0.5 }] },
      { ...body, name: "x".repeat(MAX_INPUT_LENGTH + 1) },
      body,
    ]) {
      expect((await api.post(EVENTS, bad)).status).toBe(400);
    }
    expect((await api.put(path, body)).status).toBe(400);
    expect((await api.put(path, { ...edit, holds: [] })).status).toBe(400);
    const { event: changed } = expectJson(
      await session.put(path, edit),
      200,
      events.singleSchema,
    );
    expect(changed).toEqual({
      ...event,
      name: edit.name,
      revision: changed.revision,
    });
    expect(changed.revision).not.toBe(event.revision);
    const release = { ...edit, holds: [{ ...hold, quantity: 0 }] };
    expect((await api.put(path, release)).status).toBe(409);
    expect(await getEvent(api, event.id)).toEqual(changed);
    const released = await api.put(path, {
      ...release,
      revision: changed.revision,
    });
    expect(expectJson(released, 200, events.singleSchema).event.holds).toEqual(
      [],
    );
    expect((await api.get(EVENTS)).body).toEqual({
      "service-events": [
        { date: span.date, holds: [], id: event.id, name: edit.name },
      ],
    });
  });

  it("replays the original cost at its current amount after a correction, release and reversal", async () => {
    const { api } = await openShop();
    const room = await addListing(api, { max_attendees: 3, name: "Hall" });
    const [linked, unlinked] = serviceExamples(room.id);
    const add = async (body: typeof linked.event) =>
      expectJson(await api.post(EVENTS, body), 201, events.singleSchema).event;
    const held = await add(linked.event);
    const other = await add(unlinked.event);
    const [body] = linked.costs(held.id);
    const [business] = unlinked.costs(other.id);
    const record = (values: unknown) => api.post(COSTS, values);
    expectApiError(
      await record({ ...body, event_id: other.id }),
      400,
      "This service event does not hold that listing.",
    );
    expectApiError(
      await record({ ...body, event_id: 999999 }),
      404,
      "Event not found",
    );
    for (const bad of [
      { amount: 0 },
      { amount: 25.5 },
      { listing_id: 0 },
      { listing_id: undefined },
      { memo: "\x00svc_adj:1" },
      { idempotency_key: "   " },
      { idempotency_key: undefined },
    ]) {
      expect((await record({ ...body, ...bad })).status).toBe(400);
    }
    expect((await getEvent(api, held.id)).costs).toEqual([]);
    const recorded = await record(body);
    const created = expectJson(recorded, 201, costs.singleSchema);
    expect(recorded.body).toEqual(created);
    expect(created.kind).toBe("recorded");
    const { cost } = created;
    expect(cost).toMatchObject({
      amount: body.amount,
      listing_id: room.id,
      memo: body.memo,
    });
    const replay = async (expected: typeof cost) => {
      const answer = expectJson(await record(body), 200, costs.singleSchema);
      expect(answer).toEqual({ cost: expected, kind: "replayed" });
      expect((await getEvent(api, held.id)).costs).toEqual([expected]);
    };
    await replay(cost);
    expect((await record({ ...body, memo: "Different" })).status).toBe(409);
    const mismatched = await record({
      ...business,
      idempotency_key: body.idempotency_key,
    });
    expect(mismatched.status).toBe(409);
    expect((await getEvent(api, other.id)).costs).toEqual([]);
    const path = `${COSTS}/${cost.id}`;
    const correction = {
      amount: 3000,
      event_id: held.id,
      revision: cost.revision,
    };
    expectApiError(
      await api.put(path, { ...correction, event_id: other.id }),
      404,
      "Cost not found",
    );
    const missing = await api.put(path, { ...correction, revision: undefined });
    expect(missing.status).toBe(400);
    const save = async (edit: typeof correction) => {
      const saved = expectJson(
        await api.put(path, edit),
        200,
        costs.singleSchema,
      );
      expect(saved.kind).toBe("saved");
      expect(saved.cost).toEqual({
        ...cost,
        amount: edit.amount,
        revision: saved.cost.revision,
      });
      expect(saved.cost.revision).not.toBe(edit.revision);
      expect((await api.put(path, edit)).body).toEqual(saved);
      await replay(saved.cost);
      return saved.cost;
    };
    const corrected = await save(correction);
    expect((await api.put(path, { ...correction, amount: 0 })).status).toBe(
      409,
    );
    const released = await api.put(`${EVENTS}/${held.id}`, {
      ...linked.event,
      date: "2099-03-04",
      holds: [{ listing_id: room.id, quantity: 0 }],
      revision: held.revision,
    });
    expect(released.status).toBe(200);
    await save({ ...correction, amount: 0, revision: corrected.revision });
    expect((await api.put(path, correction)).status).toBe(409);
    const expense = expectJson(await record(business), 201, costs.singleSchema);
    expect(expense.cost).toMatchObject({
      amount: business.amount,
      listing_id: null,
      memo: business.memo,
    });
    expect((await getEvent(api, other.id)).costs).toEqual([expense.cost]);
  });
});
