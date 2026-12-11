import { executeReturningRow } from "#db/client.ts";
import { tables } from "#db/select/tables.ts";
import {
  allKitLinksQuery,
  attachStockItemAccessory,
  kitLinkOps,
  updateStockItemAccessory,
} from "#db/stock/accessories.ts";
import { insertInto } from "#db/write.ts";
import {
  findLinkPair,
  type ItemEndpointAction,
  observeLinkTrail,
  prepareStockItems,
  readItemsAnd,
  sendItemEndpoint,
} from "#scripts/verify-models/stock-link-model.ts";
import { okResult } from "#shared/result.ts";

type Id = 1 | 2 | 3;

/** Parent (or target item), accessory, quantity, and packed flag. Zero and
 *  false mark unused arguments. */
export type KitCommand =
  | readonly ["attach" | "update", Id, Id, 1 | 2, boolean]
  | readonly ["detach", Id, Id, 0, false]
  | readonly [ItemEndpointAction, Id, 0, 0, false];

type Fixture = Awaited<ReturnType<typeof prepare>>;

const SKU: readonly ["", "A", "B", "C"] = ["", "A", "B", "C"];

const prepare = () => prepareStockItems(["bulk", "bulk", "unit"]);

const edgeCode = (row?: {
  readonly packedInsideParent: boolean;
  readonly quantityRequired: number;
}): number =>
  row === undefined
    ? 0
    : row.quantityRequired + (row.packedInsideParent ? 2 : 0);

type EdgeKey = "AB" | "AC" | "BA" | "BC" | "CA" | "CB";

/* jscpd:ignore-start -- static data, not code */
const EDGE_PAIRS: readonly (readonly [EdgeKey, Id, Id])[] = [
  ["AB", 1, 2],
  ["AC", 1, 3],
  ["BA", 2, 1],
  ["BC", 2, 3],
  ["CA", 3, 1],
  ["CB", 3, 2],
];
/* jscpd:ignore-end */

/** Read all three items and all six directed edges straight from the tables,
 *  so no join hides an orphan or an illegal cycle. */
const stored = async (fixture: Fixture) => {
  const {
    revision,
    rows: [links],
    stateOf,
  } = await readItemsAnd(fixture.items, [allKitLinksQuery()]);
  const edges = Object.fromEntries(
    EDGE_PAIRS.map(([key, parentId, accessoryId]) => [
      key,
      edgeCode(
        findLinkPair(
          links,
          "parentItemId",
          "accessoryItemId",
          fixture.itemId(parentId),
          fixture.itemId(accessoryId),
        ),
      ),
    ]),
  ) as Record<EdgeKey, number>;
  return {
    revision,
    state: {
      A: stateOf(1),
      B: stateOf(2),
      C: stateOf(3),
      ...edges,
    },
  };
};

export type KitFault = "cycleLink" | "retiredLinked" | "wrongEdge";

const send = async (
  fixture: Fixture,
  [action, parent, accessory, quantity, packed]: KitCommand,
  revision: (id: Id) => number,
  fault?: KitFault,
) => {
  const parentId = fixture.itemId(parent);
  const accessoryId = fixture.itemId(accessory);
  switch (action) {
    case "attach":
      if (fault === "cycleLink") {
        // Bypass the recursive cycle guard on the isolated DB only.
        return okResult(
          await executeReturningRow(
            insertInto(tables.stock_item_accessories, {
              accessoryItemId: accessoryId,
              packedInsideParent: Number(packed),
              parentItemId: parentId,
              quantityRequired: quantity,
              requiredInKit: 1,
            }).returning("parentItemId"),
          ),
        );
      }
      return attachStockItemAccessory(parentId, {
        accessoryItemId: accessoryId,
        packedInsideParent: packed,
        quantityRequired: quantity,
        requiredInKit: true,
      });
    case "update":
      return updateStockItemAccessory(
        fault === "wrongEdge" ? fixture.itemId(2) : parentId,
        accessoryId,
        { packedInsideParent: packed, quantityRequired: quantity },
      );
    case "detach":
      return kitLinkOps.detach(parentId, accessoryId);
    default:
      return sendItemEndpoint(
        action,
        parentId,
        SKU[parent],
        fixture.home,
        revision(parent),
        fault === "retiredLinked",
      );
  }
};

export const observeKitLinks = observeLinkTrail({
  fieldsOf: ([action, parent, accessory, quantity, packed]: KitCommand) => ({
    accessory,
    action,
    packed,
    parent,
    quantity,
  }),
  prepare,
  send,
  stored,
});
