import { zip } from "@std/collections/zip";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import {
  deleteStockItem,
  type StockItem,
  stockItemWrites,
  transitionStockItem,
} from "#db/stock/items.ts";
import { mapSequential } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import { type Result, requireSuccess } from "#shared/result.ts";
import type { LinkResult } from "#shared/stock/catalogue-impact.ts";
import { observedSteps } from "#test-utils/observed-steps.ts";
import {
  addItem,
  addLocation,
  itemForm,
  withStockDb,
  writeOutcome,
} from "./stock-fixtures.ts";

const SKUS = ["A", "B", "C"] as const;

export type StockItems = {
  readonly home: number;
  readonly itemId: (id: number) => number;
  readonly sku: (id: number) => string;
};

/** IDs start at one. Zero marks an unused endpoint. */
export const prepareStockItems = async (
  modes: readonly ("bulk" | "unit")[],
): Promise<StockItems> => {
  const home = await addLocation("SITE", "");
  const created = await mapSequential(
    async ([sku, mode]: readonly [string, "bulk" | "unit"]) => {
      if (mode === "unit") return (await addItem(sku, home.id)).id;
      return requireSuccess(
        await stockItemWrites.create({
          ...itemForm(sku, home.id, null),
          trackingMode: "bulk",
        }),
      ).id;
    },
  )(zip(SKUS, modes));
  return {
    home: home.id,
    itemId: (id) =>
      id === 0
        ? 0
        : requireValue(created[id - 1], `Missing fixture item ${id}`),
    sku: (id) => requireValue(SKUS[id - 1], `Missing fixture SKU ${id}`),
  };
};

/** The fixture uses only available and retired items. */
export const linkItemState = (
  row?: Pick<StockItem, "status" | "trackingMode">,
) => {
  if (!row) return "absent";
  if (row.status === "retired") return "retired";
  if (row.status !== "available") {
    throw new Error(`Unexpected stock item status: ${row.status}`);
  }
  return row.trackingMode;
};

/** Read all endpoints and links in the same batch before each command. */
export const linkSnapshot =
  <const Extra extends readonly SqlStatement[]>(...queries: Extra) =>
  async (fixture: StockItems) => {
    const [items, ...rows] = await readBatchPrimary([
      from(tables.stock_items).pick("id", "status", "trackingMode", "revision"),
      ...queries,
    ]);
    const rowOf = (id: number) => {
      const itemId = fixture.itemId(id);
      return items.find((row) => row.id === itemId);
    };
    const revision = (id: number) => rowOf(id)?.revision ?? 0;
    const stateOf = (id: number) => linkItemState(rowOf(id));
    const snapshot = <State extends object>(links: State) => ({
      revision,
      state: {
        A: stateOf(1),
        aRevision: revision(1),
        B: stateOf(2),
        bRevision: revision(2),
        ...links,
      },
    });
    return { revision, rows, snapshot, stateOf };
  };

/** Find the stored link row matching two numeric endpoint columns. */
export const findLinkPair = <
  Row extends Record<string, unknown>,
  LeftKey extends keyof Row,
  RightKey extends keyof Row,
>(
  rows: readonly Row[],
  leftKey: LeftKey,
  rightKey: RightKey,
  leftId: number,
  rightId: number,
): Row | undefined =>
  rows.find((row) => row[leftKey] === leftId && row[rightKey] === rightId);

export type ItemEndpointAction =
  | "deleteItem"
  | "retire"
  | "setBulk"
  | "setUnit";

export const sendItemEndpoint = async (
  action: ItemEndpointAction,
  id: number,
  sku: string,
  homeId: number,
  revision: number,
): Promise<Result<unknown, string>> => {
  if (action === "retire") {
    return transitionStockItem(id, { event: "retire", revision });
  }
  if (action === "deleteItem") return deleteStockItem(id);
  return stockItemWrites.update(id, {
    ...itemForm(sku, homeId, revision),
    trackingMode: action === "setUnit" ? "unit" : "bulk",
  });
};

type StoredSnapshot<
  State extends Record<string, unknown>,
  Id extends number,
> = {
  readonly revision: (id: Id) => number;
  readonly state: State;
};

export const observeLinkTrail =
  <
    Fixture,
    Command,
    State extends Record<string, unknown>,
    Id extends number,
  >(spec: {
    readonly prepare: () => Promise<Fixture>;
    readonly send: (
      fixture: Fixture,
      command: Command,
      revision: (id: Id) => number,
    ) => Promise<LinkResult<unknown, string>>;
    readonly stored: (fixture: Fixture) => Promise<StoredSnapshot<State, Id>>;
  }) =>
  (commands: readonly Command[]) =>
    withStockDb(async () => {
      const fixture = await spec.prepare();
      return observedSteps(
        () => spec.stored(fixture),
        async (command: Command, before) =>
          writeOutcome(await spec.send(fixture, command, before.revision)),
      )(commands);
    });
