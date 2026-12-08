import {
  deleteStockItem,
  getAllStockItems,
  getStockItemMovements,
  stockItemWrites,
  transitionStockItem,
} from "#db/stock/items.ts";
import type { TlaFact } from "#scripts/verify-models/data.ts";
import {
  addItem,
  addLocation,
  atBothAges,
  atCurrentAge,
  commandModel,
  itemForm,
  movedTo,
  sendInOrder,
} from "#scripts/verify-models/stock-fixtures.ts";
import {
  STOCK_ITEM_MACHINE,
  type StockItemEvent,
  type StockItemStatus,
  StockItemStatusSchema,
} from "#shared/stock/machines.ts";

/* jscpd:ignore-start -- static data, not code */
const fields = {
  action: "Str",
  afterNewestFrom: "Str",
  afterNewestTo: "Str",
  afterRevision: "Int",
  afterRows: "Int",
  afterStatus: "Str",
  beforeNewestFrom: "Str",
  beforeNewestTo: "Str",
  beforeRevision: "Int",
  beforeRows: "Int",
  beforeStatus: "Str",
  outcome: "Str",
  requestRevision: "Int",
} as const;

/** The events that bring a new item to each status. A new status is a type
 *  error here until it has a route. */
const ROUTES: Record<StockItemStatus, readonly StockItemEvent[]> = {
  available: [],
  checked_out: ["check_out"],
  damaged: ["report_damaged"],
  in_transit: ["dispatch_transfer"],
  maintenance: ["start_maintenance"],
  missing: ["report_missing"],
  reserved: ["reserve"],
  retired: ["retire"],
};
/* jscpd:ignore-end */

type Fact = TlaFact<typeof fields>;

/** The commands that carry the revision of the page. */
const REVISION_ACTIONS = [
  ...STOCK_ITEM_MACHINE.EventSchema.options,
  "save",
] as const;

const ACTIONS = [...REVISION_ACTIONS, "delete"] as const;

type Action = (typeof ACTIONS)[number];

/** One command, and the item that it meets. `stale` means that another
 *  operator saved the item after the page read its revision. */
type Case = {
  readonly action: Action;
  readonly stale: boolean;
  readonly status: StockItemStatus | "absent";
};

/** Each command against each status, with the current revision and with an
 *  old one, and each command against a deleted item. A delete carries no
 *  revision. */
const CASES: readonly Case[] = [
  ...StockItemStatusSchema.options.flatMap((status) => [
    ...atBothAges(REVISION_ACTIONS, { status }),
    ...atCurrentAge(["delete"] as const, { status }),
  ]),
  ...atCurrentAge(ACTIONS, { status: "absent" as const }),
];

/** What the database holds for one item. Zero denotes no revision, and
 *  `none` denotes no row of history. */
const stored = async (id: number) => {
  const row = (await getAllStockItems()).find((item) => item.id === id);
  const rows = await getStockItemMovements(id);
  return {
    newestFrom: rows[0]?.fromStatus ?? "none",
    newestTo: rows[0]?.toStatus ?? "none",
    revision: row?.revision ?? 0,
    rows: rows.length,
    status: row?.status ?? ("absent" as const),
  };
};

/** Send one command. `revision` is the revision that the page read. */
const send = (
  action: Action,
  id: number,
  sku: string,
  locationId: number,
  revision: number,
) => {
  switch (action) {
    case "save":
      return stockItemWrites.update(id, itemForm(sku, locationId, revision));
    case "delete":
      return deleteStockItem(id);
    default:
      return transitionStockItem(id, { event: action, revision });
  }
};

/** Add one item at a new location, and move it to the status of the case. */
const prepare = async (at: number, kase: Case) => {
  const sku = `T${at}`;
  const location = await addLocation(`S${at}`, "");
  const { id } = await addItem(sku, location.id);
  await sendInOrder(
    ROUTES[kase.status === "absent" ? "retired" : kase.status],
    sku,
    async (event) =>
      transitionStockItem(id, { event, revision: (await stored(id)).revision }),
  );
  return {
    id,
    name: sku,
    send: (action: Action, page: number) =>
      send(action, id, sku, location.id, page),
  };
};

const commands = commandModel("StockItemCommands", fields, CASES, {
  carriesRevision: (action) => action !== "delete",
  fact: (observed) => observed,
  prepare,
  read: stored,
  remove: deleteStockItem,
});

/** The write of a status event that the command must refuse. */
const moved =
  (afterStatus: StockItemStatus) =>
  (fact: Fact): Partial<Fact> => ({
    ...movedTo(afterStatus)(fact),
    afterNewestFrom: fact.beforeStatus,
    afterNewestTo: afterStatus,
    afterRows: fact.beforeRows + 1,
  });

export const stockItemCommandData = commands.data;

/* jscpd:ignore-start -- static data, not code */
/** A stale command commits, as it would without the revision check. */
export const staleCheckInData = commands.control(
  { action: "check_in", beforeStatus: "missing", outcome: "stale" },
  moved("available"),
);

/** A retired item returns to use. */
export const releasedRetiredData = commands.control(
  { action: "release", beforeStatus: "retired", outcome: "refused" },
  moved("available"),
);

/** A delete removes an item that is not retired. */
export const deletedInUseData = commands.control(
  { action: "delete", beforeStatus: "available" },
  () => ({
    afterNewestFrom: "none",
    afterNewestTo: "none",
    afterRevision: 0,
    afterRows: 0,
    afterStatus: "absent",
    outcome: "written",
  }),
);

/** A status changes, and the history gets no row. */
export const moveWithoutHistoryData = commands.control(
  { action: "check_out", beforeStatus: "available", outcome: "written" },
  (fact) => ({ afterNewestFrom: "none", afterRows: fact.beforeRows }),
);

/** The second delete fails with a server error instead of not found. */
export const failedSecondDeleteData = commands.control(
  { action: "delete", beforeStatus: "absent" },
  () => ({ outcome: "failed" }),
);
/* jscpd:ignore-end */
