/**
 * The steps that every stock item test shares: a warehouse with one listing
 * and one bin, and another system that adds and changes stock items over the
 * admin JSON API.
 */

import { expect } from "@std/expect";
import * as v from "valibot";
import { t } from "#i18n";
import {
  STOCK_ITEM_FAILURE_STATUS,
  type StockItemFailure,
  type StockItemTransition,
} from "#shared/stock/items.ts";
import type { Answer, Api } from "#test/blackbox/api.ts";
import type { App } from "#test/blackbox/driver.ts";
import { listRows } from "#test/blackbox/record-pages.ts";
import { addListing } from "#test/blackbox/seed.ts";
import {
  addLocation,
  listedRows,
  openWarehouse,
} from "#test/blackbox/stock-locations.ts";
import { withStockMovementFault } from "#test-utils/db-fault.ts";

export const PATH = "/api/admin/stock-items";
export const LIST = "/admin/stock/items";

const Measure = v.nullable(v.number());

export const Row = v.strictObject({
  description: v.string(),
  height_mm: Measure,
  id: v.number(),
  item_kind: v.string(),
  length_mm: Measure,
  listing_id: v.nullable(v.number()),
  location_id: v.number(),
  name: v.string(),
  quantity: v.number(),
  revision: v.number(),
  sku: v.string(),
  status: v.string(),
  tracking_mode: v.string(),
  weight_g: Measure,
  width_mm: Measure,
});
export type Row = v.InferOutput<typeof Row>;

const ItemAnswer = v.object({ item: Row });

/** The owner with the warehouse on, a key, a listing named Tent, and a bin
 *  with the code B1. */
export const stockRoom = async () => {
  const shop = await openWarehouse();
  const listing = await addListing(shop.api, {
    max_attendees: 5,
    name: "Tent",
  });
  const bin = await addLocation(shop.api, ["bin", "B1"]);
  return { ...shop, bin, listing };
};
export type StockRoom = Awaited<ReturnType<typeof stockRoom>>;

/** The body of a main item of the listing, in the bin. */
export const itemBody = (
  { bin, listing }: Pick<StockRoom, "bin" | "listing">,
  more: Record<string, unknown> = {},
): Record<string, unknown> => ({
  listing_id: listing.id,
  location_id: bin.id,
  name: "Tent one",
  sku: "TENT-01",
  ...more,
});

/** The item that a write answered with. */
export const savedItem = ({ body }: Answer): Row =>
  v.parse(ItemAnswer, body).item;

/** Add one item. */
export const addItem = async (
  api: Api,
  body: Record<string, unknown>,
): Promise<Row> => {
  const answer = await api.post(PATH, body);
  expect([answer.status, answer.body]).toEqual([201, answer.body]);
  return savedItem(answer);
};

/** Every item that the list route answers, in its order. */
export const listedItems = listedRows(PATH, "stock-items", Row);

/** A reason that the API answers with a message of the catalog. */
export type ItemRefusalKey = Exclude<StockItemFailure, "notFound">;

/** The answer of a save that a rule refuses. */
export const itemRefusal = (key: ItemRefusalKey): [number, string] => [
  STOCK_ITEM_FAILURE_STATUS[key],
  t(`stock.item.error.${key}`),
];

/** Change one item. The body names the revision that the caller read. */
export const changeItem = (
  api: Api,
  id: number,
  body: Record<string, unknown>,
): Promise<Answer> => api.put(`${PATH}/${id}`, body);

/** Fire one event of the status machine on one item. */
export const moveItem = (
  api: Api,
  id: number,
  event: StockItemTransition["event"],
  revision: StockItemTransition["revision"],
): Promise<Answer> => api.post(`${PATH}/${id}/transition`, { event, revision });

/** Add one item and retire it, so that the owner can delete it. */
export const addRetiredItem = async (
  api: Api,
  body: Record<string, unknown>,
): Promise<Row> => {
  const item = await addItem(api, body);
  return savedItem(await moveItem(api, item.id, "retire", item.revision));
};

/** The History table of one item, with the newest row first: what
 *  happened, and the value before and after. */
export const historyOf = async (app: App, id: number): Promise<string[][]> =>
  (await listRows(app, `${LIST}/${id}`)).map(([, ...row]) => row);

/** Send one write while the history refuses each new row of `kind`. The
 *  write must fail, and the new item of the first bin must stay as it was. */
export const expectKeptWithoutHistory = async (
  { api, app }: Pick<StockRoom, "api" | "app">,
  item: Row,
  kind: Parameters<typeof withStockMovementFault>[0],
  write: () => Promise<Answer>,
): Promise<void> => {
  await expect(withStockMovementFault(kind)(write)).rejects.toThrow(
    "stock movement write refused",
  );
  expect(await listedItems(api)).toEqual([item]);
  expect(await historyOf(app, item.id)).toEqual([["Added", "—", "B1"]]);
};
