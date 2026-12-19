import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  attachStockItemAccessory,
  directKitLinks,
  kitLinkOps,
} from "#db/stock/accessories.ts";
import {
  deleteStockItem,
  itemMovementsQuery,
  shownMovement,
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
import { requireSuccess } from "#shared/result.ts";
import type { MovementPlace } from "#shared/stock/items.ts";
import {
  STOCK_ITEM_MACHINE,
  type StockItemEvent,
  type StockItemStatus,
  StockItemStatusSchema,
} from "#shared/stock/machines.ts";

/** Reserved describes availability. No status command can set it. */
const physicalStatuses = StockItemStatusSchema.options.filter(
  (status) => status !== "reserved",
);
type PhysicalStatus = (typeof physicalStatuses)[number];

/* jscpd:ignore-start -- static data, not code */
const fields = {
  action: "Str",
  afterLinked: "Bool",
  afterLocation: "Str",
  afterNewestFrom: "Str",
  afterNewestFromLocation: "Str",
  afterNewestKind: "Str",
  afterNewestTo: "Str",
  afterNewestToLocation: "Str",
  afterRevision: "Int",
  afterRows: "Int",
  afterStatus: "Str",
  beforeLinked: "Bool",
  beforeLocation: "Str",
  beforeNewestFrom: "Str",
  beforeNewestFromLocation: "Str",
  beforeNewestKind: "Str",
  beforeNewestTo: "Str",
  beforeNewestToLocation: "Str",
  beforeRevision: "Int",
  beforeRows: "Int",
  beforeStatus: "Str",
  outcome: "Str",
  requestRevision: "Int",
} as const;

/** The events that bring a new item to each status. A new status is a type
 *  error here until it has a route. */
const ROUTES: Record<PhysicalStatus, readonly StockItemEvent[]> = {
  available: [],
  checked_out: ["check_out"],
  damaged: ["report_damaged"],
  in_transit: ["dispatch_transfer"],
  maintenance: ["start_maintenance"],
  missing: ["report_missing"],
  retired: ["retire"],
};
/* jscpd:ignore-end */

type Fact = TlaFact<typeof fields>;

/** The commands that carry the revision of the page. A `save` keeps the
 *  location of the item. A `move` is a save that names another location. */
const REVISION_ACTIONS = [
  ...STOCK_ITEM_MACHINE.EventSchema.options,
  "save",
  "move",
] as const;

const ACTIONS = [...REVISION_ACTIONS, "delete", "attach", "detach"] as const;

type Action = (typeof ACTIONS)[number];

/** One command, and the item that it meets. `stale` means that another
 *  operator saved the item after the page read its revision. */
type Case = {
  readonly action: Action;
  readonly linked?: boolean;
  readonly stale: boolean;
  readonly status: PhysicalStatus | "absent";
};

/** Each command against each status, with the current revision and with an
 *  old one, kit-link cases for attach/detach/retire, and each command against
 *  a deleted item. Delete, attach, and detach carry no revision. */
const CASES: readonly Case[] = [
  ...physicalStatuses.flatMap((status) => [
    ...atBothAges(REVISION_ACTIONS, { status }),
    ...atCurrentAge(["delete"] as const, { status }),
  ]),
  ...atCurrentAge([...REVISION_ACTIONS, "delete"] as const, {
    status: "absent" as const,
  }),
  ...physicalStatuses.flatMap((status) =>
    atCurrentAge(["attach"] as const, { status }),
  ),
  ...(["available", "maintenance", "damaged", "missing"] as const).flatMap(
    (status) =>
      atCurrentAge(["retire", "attach", "detach"] as const, {
        linked: true,
        status,
      }),
  ),
  ...atCurrentAge(["attach"] as const, { status: "absent" as const }),
];

/** The path of a location as a fact names it. */
const placeName = (place: MovementPlace): string =>
  typeof place === "string" ? place : place.path;

/** What the database holds for one item. Zero denotes no revision, and
 *  `none` denotes no row of history, no status, or no location. A location
 *  is its path. */
const stored = async (id: number) => {
  const [[row], links, history] = await readBatchPrimary([
    from(tables.stock_items, { location: {} })
      .where({ id })
      .select((item) => ({
        location: item.location.path,
        revision: item.revision,
        status: item.status,
      })),
    directKitLinks(id).probe(),
    itemMovementsQuery(id),
  ]);
  const newest = history[0] && shownMovement(history[0]);
  return {
    linked: links.length > 0,
    location: row?.location ?? "none",
    newestFrom: newest?.fromStatus ?? "none",
    newestFromLocation: placeName(newest?.fromPlace ?? "none"),
    newestKind: newest?.kind ?? "none",
    newestTo: newest?.toStatus ?? "none",
    newestToLocation: placeName(newest?.toPlace ?? "none"),
    revision: row?.revision ?? 0,
    rows: history.length,
    status: row?.status ?? ("absent" as const),
  };
};

/** The locations and companion accessory item used by commands for one case. */
type Places = {
  readonly accessoryId: number;
  readonly home: number;
  readonly other: number;
};

/** Send one command. `revision` is the revision that the page read. */
const send = (
  action: Action,
  id: number,
  sku: string,
  places: Places,
  revision: number,
) => {
  switch (action) {
    case "save":
      return stockItemWrites.update(id, itemForm(sku, places.home, revision));
    case "move":
      return stockItemWrites.update(id, itemForm(sku, places.other, revision));
    case "delete":
      return deleteStockItem(id);
    case "attach":
      return attachStockItemAccessory(id, {
        accessoryItemId: places.accessoryId,
        packedInsideParent: false,
        quantityRequired: 1,
        requiredInKit: true,
      });
    case "detach":
      return kitLinkOps.detach(id, places.accessoryId);
    default:
      return transitionStockItem(id, { event: action, revision });
  }
};

/** Add one item at a new location, and bring it to the status of the case.
 *  A second new location waits for a move, and a companion item serves kit
 *  links. */
const prepare = async (at: number, kase: Case) => {
  const sku = `T${at}`;
  const home = await addLocation(`S${at}`, "");
  const other = await addLocation(`M${at}`, "");
  const { id } = await addItem(sku, home.id);
  const accessory = await addItem(`A${at}`, home.id);
  await sendInOrder(
    ROUTES[kase.status === "absent" ? "retired" : kase.status],
    sku,
    async (event) =>
      transitionStockItem(id, { event, revision: (await stored(id)).revision }),
  );
  if (kase.linked === true) {
    requireSuccess(
      await attachStockItemAccessory(id, {
        accessoryItemId: accessory.id,
        packedInsideParent: false,
        quantityRequired: 1,
        requiredInKit: true,
      }),
      `Setup link for ${sku}`,
    );
  }
  return {
    id,
    name: sku,
    send: (action: Action, page: number) =>
      send(
        action,
        id,
        sku,
        { accessoryId: accessory.id, home: home.id, other: other.id },
        page,
      ),
  };
};

const commands = commandModel("StockItemCommands", fields, CASES, {
  carriesRevision: (action) =>
    action !== "delete" && action !== "attach" && action !== "detach",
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
    afterNewestFromLocation: "none",
    afterNewestKind: "status_change",
    afterNewestTo: afterStatus,
    afterNewestToLocation: "none",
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
export const checkedInRetiredData = commands.control(
  { action: "check_in", beforeStatus: "retired", outcome: "refused" },
  moved("available"),
);

/** A delete removes an item that is not retired. */
export const deletedInUseData = commands.control(
  { action: "delete", beforeStatus: "available" },
  () => ({
    afterLocation: "none",
    afterNewestFrom: "none",
    afterNewestFromLocation: "none",
    afterNewestKind: "none",
    afterNewestTo: "none",
    afterNewestToLocation: "none",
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

/** An item that is checked out moves to another location. */
export const checkedOutMoveData = commands.control(
  { action: "move", beforeStatus: "checked_out", outcome: "not_movable" },
  (fact) => ({
    afterLocation: "elsewhere",
    afterNewestFrom: "checked_out",
    afterNewestFromLocation: fact.beforeLocation,
    afterNewestKind: "move",
    afterNewestTo: "checked_out",
    afterNewestToLocation: "elsewhere",
    afterRevision: fact.beforeRevision + 1,
    afterRows: fact.beforeRows + 1,
    outcome: "written",
  }),
);

/** An item moves, and the history gets no row. */
export const locationMoveWithoutHistoryData = commands.control(
  { action: "move", beforeStatus: "available", outcome: "written" },
  (fact) => ({
    afterNewestFrom: fact.beforeNewestFrom,
    afterNewestFromLocation: fact.beforeNewestFromLocation,
    afterNewestKind: fact.beforeNewestKind,
    afterNewestTo: fact.beforeNewestTo,
    afterNewestToLocation: fact.beforeNewestToLocation,
    afterRows: fact.beforeRows,
  }),
);

/** A linked item retires without detaching its kit links first. */
export const retireLinkedData = commands.control(
  {
    action: "retire",
    beforeLinked: true,
    beforeStatus: "available",
    outcome: "has_kit_links",
  },
  moved("retired"),
);

/** The second delete fails with a server error instead of not found. */
export const failedSecondDeleteData = commands.control(
  { action: "delete", beforeStatus: "absent" },
  () => ({ outcome: "failed" }),
);
/* jscpd:ignore-end */
