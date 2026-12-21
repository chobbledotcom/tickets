import { mapValues } from "@std/collections/map-values";
import {
  allKitLinksQuery,
  attachStockItemAccessory,
  kitLinkOps,
  updateStockItemAccessory,
} from "#db/stock/accessories.ts";
import {
  findLinkPair,
  type ItemEndpointAction,
  linkSnapshot,
  observeLinkTrail,
  prepareStockItems,
  type StockItems,
  sendItemEndpoint,
} from "#scripts/verify-models/stock-links.ts";

type Id = 1 | 2 | 3;

/** Parent (or target item), accessory, quantity, and packed flag. Zero and
 *  false mark unused arguments. */
type KitCommand =
  | readonly ["attach" | "update", Id, Id, 1 | 2, boolean]
  | readonly ["detach", Id, Id, 0, false]
  | readonly [ItemEndpointAction, Id, 0, 0, false];

const SKU: readonly ["", "A", "B", "C"] = ["", "A", "B", "C"];

const prepare = () => prepareStockItems(["bulk", "bulk", "unit"]);

const edge = (row?: {
  readonly packedInsideParent: boolean;
  readonly quantityRequired: number;
  readonly requiredInKit: boolean;
}) =>
  row === undefined
    ? null
    : {
        packed: row.packedInsideParent,
        quantity: row.quantityRequired,
        required: row.requiredInKit,
      };

/* jscpd:ignore-start -- static data, not code */
const EDGE_PAIRS = {
  AB: [1, 2],
  AC: [1, 3],
  BA: [2, 1],
  BC: [2, 3],
  CA: [3, 1],
  CB: [3, 2],
} as const satisfies Record<string, readonly [Id, Id]>;
/* jscpd:ignore-end */

/** Read all three items and all six directed edges straight from the tables,
 *  so no join hides an orphan or an illegal cycle. */
const stored = linkSnapshot(allKitLinksQuery())(
  (fixture: StockItems, items) => {
    const [links] = items.rows;
    const edges = mapValues(EDGE_PAIRS, ([parentId, accessoryId]) =>
      edge(
        findLinkPair(
          links,
          "parentItemId",
          "accessoryItemId",
          fixture.itemId(parentId),
          fixture.itemId(accessoryId),
        ),
      ),
    );
    return {
      C: items.stateOf(3),
      count: links.length,
      cRevision: items.revision(3),
      ...edges,
    };
  },
);

const send = async (
  fixture: StockItems,
  [action, parent, accessory, quantity, packed]: KitCommand,
  revision: (id: Id) => number,
) => {
  const parentId = fixture.itemId(parent);
  const accessoryId = fixture.itemId(accessory);
  switch (action) {
    case "attach":
      return attachStockItemAccessory(parentId, {
        accessoryItemId: accessoryId,
        packedInsideParent: packed,
        quantityRequired: quantity,
        requiredInKit: true,
      });
    case "update":
      return updateStockItemAccessory(parentId, accessoryId, {
        packedInsideParent: packed,
        quantityRequired: quantity,
      });
    case "detach":
      return kitLinkOps.detach(parentId, accessoryId);
    default:
      return sendItemEndpoint(
        action,
        parentId,
        SKU[parent],
        fixture.home,
        revision(parent),
      );
  }
};

export const observeKitLinks = observeLinkTrail({
  prepare,
  send,
  stored,
});
