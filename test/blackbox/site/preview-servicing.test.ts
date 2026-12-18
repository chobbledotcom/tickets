import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { PREVIEW_LISTINGS } from "#scripts/preview/fixtures.ts";
import { ensureServicing } from "#scripts/preview/servicing.ts";
import {
  type AdminApiTransport,
  adminApiGet,
  adminApiList,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import { serviceExamples } from "#shared/admin-api-example/service-fixtures.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { requireValue } from "#shared/required-value.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import {
  costEditAction,
  recordCost,
  SERVICING_PATH,
} from "#test/blackbox/servicing/cost-forms.ts";
import { followed, idFromRedirect } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const events = ADMIN_API_RESOURCES["service-events"];

const preview = async () => {
  const { api, app } = await openShop();
  const listing = PREVIEW_LISTINGS[1];
  const { id } = await addListing(api, listing);
  const listingIdByName = new Map([[listing.name, id]]);
  const send = { DELETE: api.del, GET: api.get, POST: api.post, PUT: api.put };
  const transport: AdminApiTransport = async ({ body, method, path }) => {
    const answer = await send[method](path, body);
    return { data: answer.body, status: answer.status };
  };
  const [linked, unlinked] = serviceExamples(id);
  const read = async (eventId: number) =>
    (await adminApiGet(transport, events, eventId)).event;
  const find = async (name: string) => {
    const list = await adminApiList(transport, events);
    const event = list["service-events"].find((row) => row.name === name);
    return read(requireValue(event, `Missing service event ${name}`).id);
  };
  return {
    app,
    find,
    linked,
    read,
    seed: () => ensureServicing({ listingIdByName, transport }),
    transport,
    unlinked,
  };
};

describeWithEnv("preview service costs", { db: true }, () => {
  it("skips both matches after Duplicate and still restores the other example", async () => {
    const { app, find, linked, read, seed, unlinked } = await preview();
    await seed();
    const original = await find(linked.event.name);
    const path = `${SERVICING_PATH}/${original.id}`;
    const duplicate = await app.submit(path, {}, `${path}/duplicate`);
    const copyId = idFromRedirect(duplicate, SERVICING_PATH);
    expect(copyId).not.toBe(original.id);
    const remove = `${SERVICING_PATH}/${(await find(unlinked.event.name)).id}`;
    await app.submit(remove, {}, `${remove}/delete`);

    const lines = await seed();
    const restored = await find(unlinked.event.name);
    const [{ amount, listing_id, memo }] = unlinked.costs(restored.id);
    expect(lines).toEqual([
      `Warning: More than one service event has the name ${linked.event.name}. Skipped this event and its costs.`,
      `Service event ${unlinked.event.name} created.`,
      `Service cost ${memo} recorded.`,
    ]);
    expect((await read(copyId)).costs).toEqual([]);
    expect(await read(original.id)).toEqual(original);
    expect(restored.costs).toMatchObject([{ amount, listing_id, memo }]);
  });

  it("does not mistake an operator note for the missing example cost", async () => {
    const { app, read, seed, transport, unlinked } = await preview();
    const { event } = await adminApiWrite(
      transport,
      events,
      "create",
      undefined,
      unlinked.event,
    );
    const [example] = unlinked.costs(event.id);
    const memo = `${example.memo} deposit`;
    for (const note of [
      { amount: "20", memo },
      { amount: "30", memo: example.memo },
    ]) {
      await recordCost(app, event.id, {
        ...note,
        targetListingId: "business_cost",
      });
    }
    expect(await seed()).toContain(`Service cost ${example.memo} recorded.`);
    expect(await seed()).toContain(`Service cost ${example.memo} kept.`);
    const { costs } = await read(event.id);
    expect(costs.map((cost) => [cost.memo, cost.amount])).toEqual([
      [memo, 2000],
      [example.memo, 3000],
      [example.memo, example.amount],
    ]);
  });

  it("keeps a new date, a corrected amount and a reversal on repeat runs", async () => {
    const { app, find, read, seed, transport, unlinked } = await preview();
    await seed();
    const { id, costs, revision } = await find(unlinked.event.name);
    const [{ memo }] = unlinked.costs(id);
    const date = "2027-02-16";
    const { event } = await adminApiWrite(transport, events, "update", id, {
      ...unlinked.event,
      date,
      revision,
    });
    expect(event.date).toBe(date);
    expect(event.costs).toEqual(costs);
    const page = await app.get(`${SERVICING_PATH}/${id}`);
    const action = costEditAction(page, id);
    const corrected = await followed(
      app,
      await app.submitPage(page, action, { amount: "40" }),
    );
    const expectKept = async (amount: number) => {
      const before = await read(id);
      expect(before.costs).toMatchObject([{ amount }]);
      expect(await seed()).toContain(`Service cost ${memo} kept.`);
      expect(await read(id)).toEqual(before);
    };
    await expectKept(4000);
    await app.submitPage(corrected, `${action}/reverse`);
    await expectKept(0);
  });
});
