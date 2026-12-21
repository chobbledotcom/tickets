import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  addBulkItem,
  changeItem,
  moveItem,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  addPool,
  linkPoolListing,
  POOLS_PATH,
} from "#test/blackbox/stock/pools.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const setup = async () => {
  const { api, bin, listing } = await stockRoom();
  const item = await addBulkItem({ api, bin });
  const url = `${PATH}/${item.id}`;
  const links = `${url}/listings`;
  const pair = { listing_id: listing.id, stock_item_id: item.id };
  const attach = () => api.post(links, { listing_id: listing.id });
  const readLinks = async () => (await api.get(links)).body;
  return { api, attach, item, links, listing, pair, readLinks, url };
};

describeWithEnv("competing stock listing writes", { db: true }, () => {
  it("either retires the item or attaches it, but never both", async () => {
    const { api, attach, item, pair, readLinks, url } = await setup();
    const [link, retire] = await Promise.all([
      attach(),
      moveItem(api, item.id, "retire", item.revision),
    ]);
    const linked = link.status === 201;
    expect([link.status, retire.status]).toEqual(
      linked ? [201, 409] : [409, 200],
    );
    expect(savedItem(await api.get(url)).status).toBe(
      linked ? "available" : "retired",
    );
    expect(await readLinks()).toEqual({
      listings: linked ? [{ ...pair, quantity_required: 1 }] : [],
    });
  });

  it("either deletes the listing or attaches stock to it", async () => {
    const { api, attach, listing, pair, readLinks } = await setup();
    const url = `/api/admin/listings/${listing.id}`;
    const [link, remove] = await Promise.all([
      attach(),
      api.del(url, { confirm_identifier: "Tent" }),
    ]);
    const linked = link.status === 201;
    expect([link.status, remove.status]).toEqual(
      linked ? [201, 400] : [400, 200],
    );
    expect((await api.get(url)).status).toBe(linked ? 200 : 404);
    expect(await readLinks()).toEqual({
      listings: linked ? [{ ...pair, quantity_required: 1 }] : [],
    });
  });

  it("keeps the quantity from the first of two competing pool links", async () => {
    const { api, listing } = await stockRoom();
    const pool = await addPool(api, "Tents");
    const answers = await Promise.all(
      [2, 5].map((qty) => linkPoolListing(api, pool.id, listing.id, qty)),
    );
    expect(answers.map(({ status }) => status).toSorted()).toEqual([201, 409]);
    const saved = await api.get(`${POOLS_PATH}/${pool.id}/listings`);
    expect(saved.body).toEqual({
      listings: [
        {
          listing_id: listing.id,
          pool_id: pool.id,
          quantity_required: answers[0]?.status === 201 ? 2 : 5,
        },
      ],
    });
  });

  for (const target of ["pool", "listing"]) {
    it(`cannot delete a ${target} and link it at the same time`, async () => {
      const { api, listing } = await stockRoom();
      const pool = await addPool(api, "Bell tents");
      const path = `${POOLS_PATH}/${pool.id}`;
      const [url, name, refused, missing] =
        target === "pool"
          ? ([path, pool.name, 409, 404] as const)
          : ([`/api/admin/listings/${listing.id}`, "Tent", 400, 400] as const);
      const [link, deletion] = await Promise.all([
        linkPoolListing(api, pool.id, listing.id),
        api.del(url, { confirm_identifier: name }),
      ]);
      const attached = link.status === 201;
      expect([link.status, deletion.status]).toEqual(
        attached ? [201, refused] : [missing, 200],
      );
      expect((await api.get(url)).status).toBe(attached ? 200 : 404);
      if (attached) {
        expect((await api.get(`${path}/listings`)).body).toEqual({
          listings: [
            { listing_id: listing.id, pool_id: pool.id, quantity_required: 1 },
          ],
        });
      }
    });
  }

  it("keeps unit tracking and a multi-unit requirement mutually exclusive", async () => {
    const { api, attach, item, links, listing, pair, readLinks, url } =
      await setup();
    expect((await attach()).status).toBe(201);
    const [increase, single] = await Promise.all([
      api.put(`${links}/${listing.id}`, { quantity_required: 2 }),
      changeItem(api, item.id, {
        quantity: 1,
        revision: item.revision,
        tracking_mode: "unit",
      }),
    ]);
    const bulk = increase.status === 200;
    expect([increase.status, single.status]).toEqual(
      bulk ? [200, 400] : [400, 200],
    );
    expect(savedItem(await api.get(url)).tracking_mode).toBe(
      bulk ? "bulk" : "unit",
    );
    expect(await readLinks()).toEqual({
      listings: [{ ...pair, quantity_required: bulk ? 2 : 1 }],
    });
  });
});
