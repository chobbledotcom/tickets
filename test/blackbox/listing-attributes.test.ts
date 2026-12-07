/**
 * The options that a listing selected: the owner selects them on the listing,
 * filters the listing list by them, and deletes the records that hold them.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  ATTRIBUTES,
  boxOf,
  changeAttribute,
  openWalks,
  type SeededAttribute,
  selectionOf,
} from "#test/blackbox/attributes.ts";
import { describeWithEnv } from "#test-utils/db.ts";

type Walks = Awaited<ReturnType<typeof openWalks>>;

/** The options that Walk, Run, and Hike selected, in that order. */
const selections = ({ api, hike, run, walk }: Walks): Promise<unknown[]> =>
  Promise.all([walk, run, hike].map((listing) => selectionOf(api, listing)));

/** The owner sends the Attributes tab of Walk with the box of one attribute
 *  ticked, or with no box ticked. */
const tick = ({ app, walk }: Walks, attribute?: SeededAttribute) =>
  app.submit(`/admin/listing/${walk.id}/attributes`, {
    optionIds: attribute === undefined ? null : String(attribute.optionId),
  });

/** Which of Walk, Run, and Hike the listing list links to at `query`. */
const listed = async (
  { app, hike, run, walk }: Walks,
  query: string,
): Promise<boolean[]> => {
  const { html } = await app.get(`/admin${query}`);
  return [walk, run, hike].map(({ id }) =>
    html.includes(`href="/admin/listing/${id}"`),
  );
};

/** The address part that filters the listing list by one option. */
const filterOf = ({ id, optionId }: SeededAttribute): string =>
  `attribute_${id}=${optionId}`;

describeWithEnv("listing attributes", { db: true }, () => {
  it("stores the box that the owner ticks on the Attributes tab, and no other", async () => {
    const shop = await openWalks();
    const { level, pace } = shop;

    expect((await tick(shop, level)).status).toBe(302);

    expect(await selections(shop)).toEqual([
      [level.optionId],
      [level.optionId],
      [pace.optionId, level.optionId],
    ]);
    expect([
      await boxOf(shop.app, shop.walk, level),
      await boxOf(shop.app, shop.walk, pace),
    ]).toEqual(["ticked", "empty"]);
  });

  it("clears the selection of one listing when the owner ticks no box", async () => {
    const shop = await openWalks();
    await tick(shop);
    expect(await selections(shop)).toEqual([
      [],
      [shop.level.optionId],
      [shop.pace.optionId, shop.level.optionId],
    ]);
  });

  it("shows only the listings that selected every option in the address", async () => {
    const shop = await openWalks();
    const pace = filterOf(shop.pace);
    const level = filterOf(shop.level);
    expect([
      await listed(shop, ""),
      await listed(shop, `?${pace}`),
      await listed(shop, `?${level}`),
      await listed(shop, `?${pace}&${level}`),
    ]).toEqual([
      [true, true, true],
      [true, false, true],
      [false, true, true],
      [false, false, true],
    ]);
  });

  it("removes the selection of a listing with the listing, so the attribute is free to change scope", async () => {
    const shop = await openWalks();
    const toStock = () =>
      changeAttribute(shop.api, shop.pace, { scope: "stock" });
    const statuses = [(await toStock()).status];
    for (const listing of [shop.walk, shop.hike]) {
      const address = `/admin/listing/${listing.id}/delete`;
      const name = listing === shop.walk ? "Walk" : "Hike";
      await shop.app.submit(address, { confirmIdentifier: name }, address);
      // single-assignment-ignore: one request after another
      statuses.push((await toStock()).status);
    }
    expect(statuses).toEqual([400, 400, 200]);
    expect(await selectionOf(shop.api, shop.run)).toEqual([
      shop.level.optionId,
    ]);
  });

  it("removes the options of an attribute from every listing with the attribute", async () => {
    const shop = await openWalks();
    // single-assignment-ignore: an API DELETE request, not a Map
    const answer = await shop.api.delete(`${ATTRIBUTES}/${shop.pace.id}`, {
      confirm_identifier: "Pace",
    });
    expect(answer.status).toBe(200);
    expect(await selections(shop)).toEqual([
      [],
      [shop.level.optionId],
      [shop.level.optionId],
    ]);
  });
});
