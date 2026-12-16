/**
 * The steps that every stock location test shares: the owner turns the
 * warehouse on, and another system adds, changes, and lists locations over
 * the admin JSON API.
 */

import { expect } from "@std/expect";
import * as v from "valibot";
import { t } from "#i18n";
import {
  STOCK_LOCATION_FAILURE_STATUS,
  type StockLocationFailure,
  type StockLocationTransition,
} from "#shared/stock/commands.ts";
import { LocationCapacitySchema } from "#shared/stock/wire.ts";
import type { Answer, Api } from "#test/blackbox/api.ts";
import type { App, Fields } from "#test/blackbox/driver.ts";
import { recordFacts } from "#test/blackbox/record-pages.ts";
import { openApi } from "#test/blackbox/seed.ts";
import { loggedIn } from "#test/blackbox/settings.ts";

export const PATH = "/api/admin/stock-locations";
export const LIST = "/admin/stock/locations";

const Limit = v.nullable(v.number());

export const Row = v.strictObject({
  attribute_option_ids: v.array(v.number()),
  capacity: LocationCapacitySchema,
  code: v.string(),
  id: v.number(),
  inner_height_mm: Limit,
  inner_length_mm: Limit,
  inner_width_mm: Limit,
  kind: v.string(),
  max_volume_cm3: Limit,
  max_weight_g: Limit,
  name: v.string(),
  notes: v.string(),
  parent_id: v.nullable(v.number()),
  parent_path: v.string(),
  path: v.string(),
  revision: v.number(),
  scan_token: v.string(),
  status: v.string(),
});
export type Row = v.InferOutput<typeof Row>;

const LocationAnswer = v.object({ location: Row });
const ErrorAnswer = v.object({ error: v.string() });

/** The read of every row that the list route of one stock resource answers,
 *  in its order. `key` names the rows in the answer. */
export const listedRows =
  <Key extends string, Item>(
    path: string,
    key: Key,
    row: v.GenericSchema<unknown, Item>,
  ) =>
  async (api: Api): Promise<Item[]> => {
    const answer = await api.get(path);
    expect(answer.status).toBe(200);
    const envelope = v.parse(
      v.looseObject({ [key]: v.array(row) }),
      answer.body,
    ) as Record<Key, Item[]>;
    return envelope[key];
  };

/** Every location that the list route answers, in its order. */
export const listed = listedRows(PATH, "stock-locations", Row);

/** The owner, logged in, with the warehouse feature on. */
export const warehouseOwner = async (): Promise<App> => {
  const app = await loggedIn();
  await app.submit("/admin/features/warehouse", { enabled: "true" });
  return app;
};

/** The owner with the warehouse on, and a key for the API. */
export const openWarehouse = async (): Promise<{ api: Api; app: App }> => {
  const app = await warehouseOwner();
  return { api: await openApi(app), app };
};

/** One location to add: its kind, its code, and the path it sits inside. */
export type Wanted = readonly [kind: string, code: string, parentPath?: string];

/** Add one location. Its name is its code. */
export const addLocation = async (
  api: Api,
  [kind, code, parent_path = ""]: Wanted,
  more: Record<string, unknown> = {},
): Promise<Row> => {
  const answer = await api.post(PATH, {
    code,
    kind,
    name: code,
    parent_path,
    ...more,
  });
  expect([answer.status, answer.body]).toEqual([201, answer.body]);
  return v.parse(LocationAnswer, answer.body).location;
};

/** Run `work` on each item in turn, and give back each answer in order. */
export const inTurn = async <Item extends NonNullable<unknown>, Out>(
  items: readonly Item[],
  work: (item: Item) => Promise<Out>,
): Promise<Out[]> => {
  const [first, ...rest] = items;
  if (first === undefined) return [];
  return [await work(first), ...(await inTurn(rest, work))];
};

/** Add each location in turn, so a parent exists before its children. */
export const addLocations = (
  api: Api,
  wanted: readonly Wanted[],
): Promise<Row[]> => inTurn(wanted, (one) => addLocation(api, one));

/** The owner with the warehouse on, a key, and these locations. */
export const warehouseWith = async (wanted: readonly Wanted[]) => {
  const shop = await openWarehouse();
  return { ...shop, rows: await addLocations(shop.api, wanted) };
};

/** The path and the revision of each listed location. */
export const listedPaths = async (api: Api): Promise<[string, number][]> =>
  (await listed(api)).map((row) => [row.path, row.revision]);

/** The status of one write, and its error message or null. */
export const refusalOf = ({
  body,
  status,
}: Answer): [number, string | null] => [
  status,
  v.is(ErrorAnswer, body) ? body.error : null,
];

/** The answer of a write that a tree rule refuses. */
/** A reason that the API answers with a message of the catalog. */
export type RefusalKey = Exclude<StockLocationFailure, "notFound">;

/** The error of a body whose revision is no whole number of 1 or more. */
export const NO_REVISION = "revision must be a positive whole number";

export const refusal = (key: RefusalKey): [number, string] => [
  STOCK_LOCATION_FAILURE_STATUS[key],
  t(`stock.location.error.${key}`),
];

/** The location that a write answered with. */
export const savedRow = ({ body }: Answer): Row =>
  v.parse(LocationAnswer, body).location;

/** Change one location. The body names the revision that the caller read. */
export const changeLocation = (
  api: Api,
  id: number,
  body: Record<string, unknown>,
): Promise<Answer> => api.put(`${PATH}/${id}`, body);

/** The bin keeps its ID when the shelf moves from EAST to WEST. */
export const addMovableShelf = async (api: Api) => {
  await addLocations(api, [
    ["site", "EAST"],
    ["site", "WEST"],
  ]);
  const shelf = await addLocation(api, ["shelf", "S", "EAST"]);
  const bin = await addLocation(api, ["bin", "B2", shelf.path]);
  const moveShelf = async () => {
    const answer = await changeLocation(api, shelf.id, {
      parent_path: "WEST",
      revision: shelf.revision,
    });
    expect(answer.status).toBe(200);
    return savedRow(answer);
  };
  return { bin, moveShelf };
};

/** Delete one location with the name that confirms it. */
export const removeLocation = (
  api: Api,
  id: number,
  confirm_identifier: string,
): Promise<Answer> => api.del(`${PATH}/${id}`, { confirm_identifier });

/** What each of several writes answered when they ran together, in a fixed
 *  order. */
export const raced = async (
  writes: readonly Promise<Answer>[],
): Promise<[number, string | null][]> =>
  (await Promise.all(writes)).map(refusalOf).toSorted();

/** The status and the error message of each write of a table, sent in turn. */
export const answersOf = <Case extends NonNullable<unknown>>(
  cases: readonly Case[],
  send: (one: Case) => Promise<Answer>,
): Promise<[number, string | null][]> =>
  inTurn(cases, async (one) => refusalOf(await send(one)));

/** Fire one event of the status machine on one location. */
export const moveLocation = (
  api: Api,
  id: number,
  event: StockLocationTransition["event"],
  revision: StockLocationTransition["revision"],
): Promise<Answer> => api.post(`${PATH}/${id}/transition`, { event, revision });

/** The status that the page of one stock record shows, and its buttons.
 *  `list` is the path of the list of the record. */
export const statusShown = async (
  app: App,
  list: string,
  id: number,
): Promise<[string, string[]]> => {
  const { html } = await app.get(`${list}/${id}`);
  const status = recordFacts(html).Status!;
  const [, form = ""] = html.split(`action="${list}/${id}/status"`);
  const buttons = form
    .split("</form>")[0]!
    .matchAll(/<button[^>]*name="event"[^>]*>(?:<[^>]*>)*\s*([^<]+)/g);
  return [status, [...buttons].map(([, label]) => label!.trim())];
};

/** The operator presses the button of one event on the page of a stock
 *  record. */
export const press = (
  app: App,
  list: string,
  id: number,
  event: string,
  fields?: Fields,
) => {
  const path = `${list}/${id}`;
  return app.submit(path, { event, ...fields }, `${path}/status`);
};

/** Fire the event of each row of `buttons` in turn, and read the status and
 *  the buttons that the page shows after each one. A row with no event reads
 *  the page as it is. Each answer ends with the HTTP status of the event. */
export const shownAfterEach = <Event extends string>(
  app: App,
  list: string,
  id: number,
  buttons: readonly (readonly [Event | "", ...unknown[]])[],
  move: (event: Event, revision: number) => Promise<{ status: number }>,
) =>
  inTurn(
    buttons.map(([event], revision) => [event, revision] as const),
    async ([event, revision]) => {
      const moved = event === "" ? null : await move(event, revision);
      return [
        event,
        ...(await statusShown(app, list, id)),
        moved?.status ?? 200,
      ];
    },
  );
