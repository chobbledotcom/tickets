import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import {
  createSessionApi,
  expectApiDeleteOk,
  expectApiError,
} from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { addListing } from "#test/blackbox/seed.ts";
import { formToken } from "#test/blackbox/settings.ts";
import { stockRoom } from "#test/blackbox/stock/items.ts";
import {
  addPool,
  linkPoolListing,
  POOLS_PATH,
} from "#test/blackbox/stock/pools.ts";
import { activityMessages } from "#test-utils/activity-log.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";

const links = (id: number) => `${POOLS_PATH}/${id}/listings`;

const fixture = async () => {
  const { api, app, listing } = await stockRoom();
  const pool = await addPool(api, "Shelters");
  const path = links(pool.id);
  return { api, app, listing, member: `${path}/${listing.id}`, path, pool };
};

describeWithEnv("stock pool listings API", { db: true }, () => {
  it("keeps separate quantities per listing on an empty pool", async () => {
    const { api, listing, member, path, pool } = await fixture();
    const second = await addListing(api, { max_attendees: 8, name: "Camp" });
    const row = (listing_id: number, quantity_required: number) => ({
      listing_id,
      pool_id: pool.id,
      quantity_required,
    });
    const camp = row(second.id, 10_000);
    expect(await linkPoolListing(api, pool.id, second.id, 10_000)).toEqual({
      body: { listing: camp },
      status: 201,
    });
    expect(await api.post(path, { listing_id: listing.id })).toEqual({
      body: { listing: row(listing.id, 1) },
      status: 201,
    });
    expectApiError(
      await linkPoolListing(api, pool.id, second.id, 7),
      409,
      t("stock.pool.error.listing_already_attached"),
    );
    const tent = row(listing.id, 4);
    expect(await api.put(member, { quantity_required: 4 })).toEqual({
      body: { listing: tent },
      status: 200,
    });
    expect(await api.get(path)).toEqual({
      body: { listings: [tent, camp] },
      status: 200,
    });
    await expectApiDeleteOk(api, member, "Tent");
    expect((await api.get(path)).body).toEqual({ listings: [camp] });
    const activity = await activityMessages();
    const changes = activity.filter(
      (line) =>
        line.startsWith("Stock pool 'Shelters' ") &&
        line.includes(" listing '"),
    );
    expect(changes).toEqual([
      "Stock pool 'Shelters' detached listing 'Tent'",
      "Stock pool 'Shelters' updated listing 'Tent'",
      "Stock pool 'Shelters' attached listing 'Tent'",
      "Stock pool 'Shelters' attached listing 'Camp'",
    ]);
  });

  it("accepts only whole quantities from 1 to 10000 on both writes", async () => {
    const { api, listing, member, path, pool } = await fixture();
    const invalid = [0, -1, 1.5, "2", null, 10_001];
    for (const quantity_required of invalid) {
      const body = { listing_id: listing.id, quantity_required };
      expect((await api.post(path, body)).status).toBe(400);
    }
    expect((await linkPoolListing(api, pool.id, listing.id)).status).toBe(201);
    const maximum = await api.put(member, { quantity_required: 10_000 });
    expect(maximum.status).toBe(200);
    for (const quantity_required of [...invalid, undefined]) {
      expect((await api.put(member, { quantity_required })).status).toBe(400);
    }
    expect((await api.get(path)).body).toEqual({
      listings: [
        { listing_id: listing.id, pool_id: pool.id, quantity_required: 10_000 },
      ],
    });
  });

  it("refuses a non-text impact token before any link change", async () => {
    const { api, listing, member, path, pool } = await fixture();
    const error = "confirm_impact must be text";
    const create = { listing_id: listing.id };
    const invalid = await api.post(path, { ...create, confirm_impact: true });
    expectApiError(invalid, 400, error);
    expect((await api.post(path, create)).status).toBe(201);
    const update = { confirm_impact: 1, quantity_required: 3 };
    expectApiError(await api.put(member, update), 400, error);
    const remove = { confirm_identifier: "Tent", confirm_impact: null };
    expectApiError(await api.del(member, remove), 400, error);
    expect((await api.get(path)).body).toEqual({
      listings: [{ ...create, pool_id: pool.id, quantity_required: 1 }],
    });
  });

  it("distinguishes a missing pool, listing and link even for a bad request", async () => {
    const { api, listing, member, path, pool } = await fixture();
    const missing = links(99_999);
    const child = `${missing}/${listing.id}`;
    const confirmation = { confirm_identifier: "Tent" };
    for (const answer of [
      await api.get(missing),
      await api.post(missing, {}),
      await api.post(missing, { listing_id: listing.id }),
      await api.put(child, {}),
      await api.put(child, { quantity_required: 2 }),
      await api.del(child, confirmation),
    ]) {
      expectApiError(answer, 404, "Pool not found");
    }
    expectApiError(
      await linkPoolListing(api, pool.id, 99_999),
      400,
      t("stock.pool.error.listing_missing"),
    );
    expect((await api.post(path, {})).status).toBe(400);
    const edit = await api.put(member, { quantity_required: 2 });
    expectApiError(edit, 404, "Link not found");
    expectApiError(await api.del(member, confirmation), 404, "Link not found");
    expect((await api.get(path)).body).toEqual({ listings: [] });
  });

  it("lets managers detach only with the current listing name and bars editors", async () => {
    const { api, app, listing, member, path, pool } = await fixture();
    const csrf = await formToken(app);
    const manager = createSessionApi(
      inProcess,
      await createTestManagerSession(),
      csrf,
    );
    const { cookie } = await createTestEditorSession();
    const editor = createSessionApi(inProcess, cookie, csrf);
    const attached = await linkPoolListing(manager, pool.id, listing.id, 2);
    expect(attached.status).toBe(201);
    expectApiError(await editor.get(path), 403, "Forbidden");
    const denied = await editor.del(member, { confirm_identifier: "Tent" });
    expectApiError(denied, 403, "Forbidden");
    const renamed = await api.put(`/api/admin/listings/${listing.id}`, {
      name: "Marquee",
    });
    expect(renamed.status).toBe(200);
    for (const confirm_identifier of [undefined, "Tent", pool.name]) {
      const refused = await manager.del(member, { confirm_identifier });
      expectApiError(
        refused,
        400,
        "Listing name does not match. Please provide the exact listing name in confirm_identifier.",
      );
    }
    await expectApiDeleteOk(manager, member, " marquee ");
    expect((await manager.get(path)).body).toEqual({ listings: [] });
  });
});
