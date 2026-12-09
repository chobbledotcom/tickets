import {
  deleteStockItem,
  getAllStockItems,
  stockItemWrites,
  transitionStockItem,
} from "#db/stock/items.ts";
import {
  deleteStockLocation,
  getAllStockLocations,
  stockLocationWrites,
  transitionStockLocation,
} from "#db/stock/locations.ts";
import {
  addLocation,
  atBothAges,
  atCurrentAge,
  commandModel,
  itemForm,
  locationForm,
  movedTo,
  sendInOrder,
} from "#scripts/verify-models/stock-fixtures.ts";
import { observeInOrder } from "#scripts/verify-models/subscriptions/environment.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireSuccess } from "#shared/result.ts";
import {
  STOCK_LOCATION_MACHINE,
  type StockLocationEvent,
  type StockLocationStatus,
  StockLocationStatusSchema,
} from "#shared/stock/machines.ts";

/* jscpd:ignore-start -- static data, not code */
const fields = {
  action: "Str",
  afterChild: "Bool",
  afterRevision: "Int",
  afterStatus: "Str",
  afterStock: "Int",
  beforeChild: "Bool",
  beforeRevision: "Int",
  beforeStatus: "Str",
  beforeStock: "Int",
  outcome: "Str",
  requestRevision: "Int",
} as const;

/** The events that bring a new location to each status. A new status is a
 *  type error here until it has a route. */
const ROUTES: Record<StockLocationStatus, readonly StockLocationEvent[]> = {
  active: [],
  full: ["mark_full"],
  maintenance: ["start_maintenance"],
  quarantine: ["quarantine"],
  retired: ["retire"],
};

/** The commands that carry no revision. Each one applies to a stored row. */
const PLAIN_ACTIONS = ["delete", "add_child", "move_in"] as const;
/* jscpd:ignore-end */

const REVISION_ACTIONS = [
  ...STOCK_LOCATION_MACHINE.EventSchema.options,
  "save",
] as const;

type Action =
  | (typeof REVISION_ACTIONS)[number]
  | (typeof PLAIN_ACTIONS)[number]
  | "remove_child"
  | "putaway"
  | "remove_item";

/** One command, and the location that it meets. `stale` means that another
 *  operator saved the location after the page read its revision. */
type Case = {
  readonly action: Action;
  readonly child: boolean;
  readonly stale: boolean;
  readonly status: StockLocationStatus | "absent";
  readonly stock?: number;
};

const withoutChild = (
  action: Action,
  status: Case["status"],
  stock = 0,
): Case => ({ action, child: false, stale: false, status, stock });

/** Each command against each status, with and without a child, and each
 *  command against a deleted location. Production cannot build a retired
 *  location with a child, so the cases hold none. */
const CASES: readonly Case[] = [
  ...StockLocationStatusSchema.options
    .flatMap((status) =>
      (status === "retired" ? [false] : [false, true]).map((child) => ({
        child,
        status,
      })),
    )
    .flatMap((state) => [
      ...atBothAges(REVISION_ACTIONS, state),
      ...atCurrentAge(
        [...PLAIN_ACTIONS, ...(state.child ? ["remove_child" as const] : [])],
        state,
      ),
    ]),
  ...[...REVISION_ACTIONS, "delete" as const].map((action) =>
    withoutChild(action, "absent"),
  ),
  ...[1, 2].flatMap((stock) =>
    (["retire", "remove_item"] as const).map((action) =>
      withoutChild(action, "active", stock),
    ),
  ),
  ...(["active", "retired", "absent"] as const).map((status) =>
    withoutChild("putaway", status),
  ),
  withoutChild("putaway", "active", 1),
];

/** What the database holds for one location. Zero denotes no revision. */
const stored = async (id: number) => {
  const [rows, items] = await Promise.all([
    getAllStockLocations(),
    getAllStockItems(),
  ]);
  const row = rows.find((location) => location.id === id);
  return {
    child: rows.find((location) => location.parentId === id),
    items: items.filter((item) => item.locationId === id),
    revision: row?.revision ?? 0,
    status: row?.status ?? ("absent" as const),
  };
};

/** Retire a location and delete it. Answers the verdict of the delete. */
const retireAndDelete = async (id: number) => {
  const { revision } = await stored(id);
  requireSuccess(
    await transitionStockLocation(id, { event: "retire", revision }),
    `The model cannot retire location ${id}`,
  );
  return deleteStockLocation(id);
};

/** Add a location, give it a child if the case asks, and move it to a
 *  status with the production commands. */
const prepare = async (
  code: string,
  child: boolean,
  status: StockLocationStatus,
  stock: number,
): Promise<number> => {
  const { id } = await addLocation(code, "");
  if (child) await addLocation("Z", code);
  await observeInOrder(
    Array.from({ length: stock }, (_, index) => index),
    async (index) =>
      requireSuccess(
        await stockItemWrites.create(itemForm(`${code}-${index}`, id, null)),
        `The model cannot add stock to ${code}`,
      ),
  );
  await sendInOrder(ROUTES[status], code, async (event) =>
    transitionStockLocation(id, {
      event,
      revision: (await stored(id)).revision,
    }),
  );
  return id;
};

/** Send one command. `revision` is the revision that the page read. */
const send = async (
  action: Action,
  id: number,
  code: string,
  revision: number,
) => {
  switch (action) {
    case "save":
      return stockLocationWrites.update(id, locationForm(code, "", revision));
    case "delete":
      return deleteStockLocation(id);
    case "add_child":
      return stockLocationWrites.create(locationForm("N", code, null));
    case "move_in": {
      const other = await addLocation(`${code}M`, "");
      return stockLocationWrites.update(
        other.id,
        locationForm(other.code, code, other.revision),
      );
    }
    case "remove_child":
      return retireAndDelete(
        requireValue((await stored(id)).child, `${code} holds no child`).id,
      );
    case "putaway":
      return stockItemWrites.create(itemForm(`${code}-N`, id, null));
    case "remove_item": {
      const item = requireValue(
        (await stored(id)).items[0],
        `${code} holds no stock`,
      );
      requireSuccess(
        await transitionStockItem(item.id, {
          event: "retire",
          revision: item.revision,
        }),
        `The model cannot retire the item ${item.sku}`,
      );
      return deleteStockItem(item.id);
    }
    default:
      return transitionStockLocation(id, { event: action, revision });
  }
};

/** The values of one location that a fact holds on each side. */
const state = async (id: number) => {
  const { child, items, revision, status } = await stored(id);
  return { child: child !== undefined, revision, status, stock: items.length };
};

/** Build the location of one case. */
const prepareCase = async (at: number, kase: Case) => {
  const code = `S${at}`;
  const id = await prepare(
    code,
    kase.child,
    kase.status === "absent" ? "retired" : kase.status,
    kase.stock ?? 0,
  );
  return {
    id,
    name: code,
    send: (action: Action, page: number) => send(action, id, code, page),
  };
};

const commands = commandModel("StockLocationCommands", fields, CASES, {
  carriesRevision: (action) => REVISION_ACTIONS.some((name) => name === action),
  fact: (observed) => observed,
  prepare: prepareCase,
  read: state,
  remove: deleteStockLocation,
});

export const stockLocationCommandData = commands.data;

/* jscpd:ignore-start -- static data, not code */
/** A stale command commits, as it would without the revision check. */
export const staleReopenData = commands.control(
  {
    action: "reopen",
    beforeChild: false,
    beforeStatus: "quarantine",
    outcome: "stale",
  },
  movedTo<StockLocationStatus>("active"),
);

/** The second delete fails with a server error instead of not found. */
export const failedSecondDeleteData = commands.control(
  { action: "delete", beforeStatus: "absent" },
  () => ({ outcome: "failed" }),
);

/** A location retires while it holds a child. */
export const retiredWithChildData = commands.control(
  {
    action: "retire",
    beforeChild: true,
    beforeStatus: "active",
    outcome: "not_empty",
  },
  movedTo<StockLocationStatus>("retired"),
);

/** A retired location takes a new child. */
export const childOfRetiredData = commands.control(
  { action: "add_child", beforeStatus: "retired" },
  () => ({ afterChild: true, outcome: "written" }),
);

/** A retired location opens again. */
export const reopenedRetiredData = commands.control(
  { action: "reopen", beforeStatus: "retired", outcome: "refused" },
  movedTo<StockLocationStatus>("active"),
);

/** A delete removes a location that is in use. */
export const deletedInUseData = commands.control(
  { action: "delete", beforeChild: false, beforeStatus: "active" },
  () => ({ afterRevision: 0, afterStatus: "absent", outcome: "written" }),
);

/** A location retires while it still holds stock. */
export const retiredWithStockData = commands.control(
  { action: "retire", beforeStatus: "active", beforeStock: 1 },
  movedTo<StockLocationStatus>("retired"),
);

/** Stock enters a retired location. */
export const stockOfRetiredData = commands.control(
  { action: "putaway", beforeStatus: "retired" },
  () => ({ afterStock: 1, outcome: "written" }),
);
/* jscpd:ignore-end */
