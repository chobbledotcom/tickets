/**
 * The steps that every stock item test shares: a warehouse with one listing
 * and one bin, and another system that adds and changes stock items over the
 * admin JSON API.
 */

import type { ResultSet } from "@libsql/client";
import { expect } from "@std/expect";
import * as v from "valibot";
import { t } from "#i18n";
import { adminApiChildCreate } from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { stateCell } from "#shared/fp-cells.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  STOCK_ITEM_FAILURE_STATUS,
  type StockItemFailure,
  type StockItemTransition,
} from "#shared/stock/items.ts";
import type { Answer, Api } from "#test/blackbox/api.ts";
import type { App } from "#test/blackbox/driver.ts";
import { recordPanel, recordRows } from "#test/blackbox/record-pages.ts";
import { addListing, createdId } from "#test/blackbox/seed.ts";
import {
  addLocation,
  listedRows,
  openWarehouse,
} from "#test/blackbox/stock/locations.ts";
import { withStockMovementFault } from "#test-utils/db-fault.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { cellText } from "#test-utils/test-browser/parsing.ts";

export const PATH = "/api/admin/stock-items";
export const LIST = "/admin/stock/items";

export const readsItem = (statement: string): boolean =>
  statement.startsWith("SELECT") &&
  statement.includes("stock_items") &&
  statement.includes("sku_index");

/** Keep the row that a replica can still serve after an edit or delete. */
export const itemSnapshot = async (api: Api, id: number) => {
  const snapshot = stateCell<ResultSet | null>(null);
  using _capture = aroundDbRead(readsItem, async (read) => {
    const rows = await read();
    snapshot.write(rows);
    return rows;
  });
  expect(await api.statusOf("GET", `${PATH}/${id}`)).toBe(200);
  return requireValue(snapshot.get(), "Expected a stock item read");
};

const Measure = v.nullable(v.number());

export const Row = v.strictObject({
  attribute_option_ids: v.optional(v.array(v.number())),
  description: v.string(),
  height_mm: Measure,
  id: v.number(),
  item_kind: v.string(),
  length_mm: Measure,
  location_id: v.number(),
  name: v.string(),
  pool_id: Measure,
  quantity: v.number(),
  revision: v.number(),
  scan_token: v.string(),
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

/** The body of a main item in the bin. */
export const itemBody = (
  { bin }: Pick<StockRoom, "bin">,
  more: Record<string, unknown> = {},
): Record<string, unknown> => ({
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

/** The status and error field of an API answer. */
export const errorOf = (answer: Answer): [number, unknown] => [
  answer.status,
  (answer.body as { error?: unknown }).error,
];

/** A stock room with a second listing alongside Tent. */
export const stockRoomWithListing = async (name: string) => {
  const room = await stockRoom();
  const secondListing = await addListing(room.api, { max_attendees: 5, name });
  return { ...room, secondListing };
};

/** Add a bulk stock item in the room's bin. */
export const addBulkItem = (
  room: Pick<StockRoom, "api" | "bin">,
  more: Record<string, unknown> = {},
): Promise<Row> =>
  addItem(
    room.api,
    itemBody(room, {
      item_kind: "accessory",
      name: "XLR Cables",
      quantity: 12,
      sku: "CBL-XLR",
      tracking_mode: "bulk",
      ...more,
    }),
  );

export const bookTwoDates = (api: Api, listingId: number) =>
  createdId(api, "/api/admin/attendees", "attendee", {
    lines: [
      { date: "2027-01-02", durationDays: 2, listingId, quantity: 2 },
      { date: "2027-01-04", durationDays: 1, listingId, quantity: 3 },
    ],
    name: "Kai",
  });

export const link = (api: Api, listingId: number, item: Row, count: number) =>
  adminApiChildCreate(
    api.transport,
    ADMIN_API_RESOURCES["stock-items"],
    "listings",
    item.id,
    { listing_id: listingId, quantity_required: count },
  );

export const attach = (
  api: Api,
  parent: Row,
  part: Row,
  count: number,
  required = true,
) =>
  adminApiChildCreate(
    api.transport,
    ADMIN_API_RESOURCES["stock-items"],
    "accessories",
    parent.id,
    {
      accessory_item_id: part.id,
      quantity_required: count,
      required_in_kit: required,
    },
  );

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
export const historyOf = async (app: App, id: number): Promise<string[][]> => {
  const page = await app.get(`${LIST}/${id}`);
  const rows = recordRows(recordPanel(page, t("stock.movement.heading")));
  return rows.map(({ cells: [, ...ends] }) => ends.map(cellText));
};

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
