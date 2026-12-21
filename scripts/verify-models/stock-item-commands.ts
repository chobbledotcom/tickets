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
import {
  addItem,
  addLocation,
  atBothAges,
  atCurrentAge,
  commandRow,
  itemForm,
  observeCommands,
  sendInOrder,
} from "#scripts/verify-models/stock-fixtures.ts";
import { requireSuccess } from "#shared/result.ts";
import type { MovementPlace } from "#shared/stock/items.ts";
import {
  STOCK_ITEM_MACHINE,
  type StockItemEvent,
  StockItemStatusSchema,
} from "#shared/stock/machines.ts";

/** Reserved describes availability. No status command can set it. */
const physicalStatuses = StockItemStatusSchema.options.filter(
  (status) => status !== "reserved",
);
type PhysicalStatus = (typeof physicalStatuses)[number];

/* jscpd:ignore-start -- static data, not code */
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

/** The path alone identifies the location in this fixture. */
const placeName = (place: MovementPlace): string =>
  typeof place === "string" ? place : place.path;

/** The newest movement comes first. A deletion must clear the whole history. */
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
  return {
    history: history.map((entry) => {
      const move = shownMovement(entry);
      return {
        from: move.fromStatus,
        fromLocation: placeName(move.fromPlace),
        kind: move.kind,
        to: move.toStatus,
        toLocation: placeName(move.toPlace),
      };
    }),
    linked: links.length > 0,
    location: row?.location ?? "none",
    ...commandRow(row),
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

export const observeItemCommands = observeCommands(CASES, {
  carriesRevision: (action) =>
    action !== "delete" && action !== "attach" && action !== "detach",
  prepare,
  read: stored,
  remove: deleteStockItem,
});
