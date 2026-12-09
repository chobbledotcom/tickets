/**
 * Stock item kit accessory link operations (`stock_item_accessories`).
 *
 * Any non-retired stock item can attach to any other as an accessory in a
 * directed acyclic graph. All link checks run inside `withTransaction`, so
 * concurrent writes cannot introduce a cycle or pack one accessory inside
 * two parents.
 */

import type { TxScope } from "#db/client.ts";
import { readBatchOn, readBatchPrimary } from "#db/read.ts";
import { existsOn, recordsOf } from "#db/record-table.ts";
import { and, equal, greaterThan, or } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import {
  commitLinkWrite,
  itemSummaryQuery,
  locationPathsById,
  pairLinkOps,
  requireAttachPair,
} from "#db/stock/link-writes.ts";
import { firstRowOn } from "#db/stock/revision-writes.ts";
import { insertInto } from "#db/write.ts";
import { requiredMapValue } from "#fp";
import type { Result } from "#shared/result.ts";
import {
  attachAccessoryRefusalOrNull,
  type KitLinkOptions,
  type StockAccessoryFailure,
  updateAccessoryRefusalOrNull,
} from "#shared/stock/accessories.ts";
import type { StockItemStatus } from "#shared/stock/machines.ts";
import { UNIT_QUANTITY } from "#shared/stock/primitives.ts";
import type { StatusState } from "#shared/stock/status-machine.ts";

const linksTable = tables.stock_item_accessories;
const itemsTable = tables.stock_items;

export type StockItemAccessory = DecodedRowOf<"stock_item_accessories">;

/** One linked item shown in a kit table on a stock item's Edit tab. */
export type StockItemKitMember = StatusState<StockItemStatus> & {
  readonly accessoryItemId: number;
  readonly itemId: number;
  readonly locationPath: string;
  readonly name: string;
  readonly packedInsideParent: boolean;
  readonly parentItemId: number;
  readonly quantityRequired: number;
  readonly requiredInKit: boolean;
  readonly sku: string;
};

const linkExists = (
  tx: TxScope,
  where: Parameters<
    ReturnType<typeof from<"stock_item_accessories">>["where"]
  >[0],
): Promise<boolean> => existsOn(tx, from(linksTable).where(where));

/** Whether an item appears as a parent or accessory in any kit link. */
export const hasKitLinks = (tx: TxScope, id: number): Promise<boolean> =>
  linkExists(tx, (link) =>
    or(equal(link.parentItemId, id), equal(link.accessoryItemId, id)),
  );

/** Whether any parent link requires more than 1 unit of this accessory. */
export const hasMultiUnitAccessoryLink = (
  tx: TxScope,
  id: number,
): Promise<boolean> =>
  linkExists(tx, (link) =>
    and(
      equal(link.accessoryItemId, id),
      greaterThan(link.quantityRequired, UNIT_QUANTITY),
    ),
  );

/** Minimal item rows for kit panels and the Attach accessory dropdown. */
export const kitItemChoicesQuery = () =>
  from(itemsTable)
    .sortedBy("id")
    .pick("id", "locationId", "name", "sku", "status");

/** Every link for the kit panels and Attach accessory choices. */
export const allKitLinksQuery = () => from(linksTable).everyColumn();

type KitChoiceItem = StatusState<StockItemStatus> & {
  readonly id: number;
  readonly locationId: number;
  readonly name: string;
  readonly sku: string;
};

/** Assemble both kit tables of `itemId` from the loaded links, items, and
 *  location paths without extra joins. */
export const kitMembersOf = (
  links: readonly StockItemAccessory[],
  items: readonly KitChoiceItem[],
  locations: readonly { readonly id: number; readonly path: string }[],
  itemId: number,
): {
  readonly accessories: StockItemKitMember[];
  readonly parents: StockItemKitMember[];
} => {
  const itemById = new Map(items.map((item) => [item.id, item]));
  const pathById = locationPathsById(locations);
  const toMember = (
    link: StockItemAccessory,
    otherId: number,
  ): StockItemKitMember => {
    const other = requiredMapValue(itemById, otherId);
    return {
      ...link,
      itemId: otherId,
      locationPath: requiredMapValue(pathById, other.locationId),
      name: other.name,
      sku: other.sku,
      status: other.status,
    };
  };
  const membersFor = (
    matchKey: "accessoryItemId" | "parentItemId",
    otherKey: "accessoryItemId" | "parentItemId",
  ): StockItemKitMember[] =>
    links
      .filter((link) => link[matchKey] === itemId)
      .toSorted((a, b) => a[otherKey] - b[otherKey])
      .map((link) => toMember(link, link[otherKey]));
  return {
    accessories: membersFor("parentItemId", "accessoryItemId"),
    parents: membersFor("accessoryItemId", "parentItemId"),
  };
};

/** Read both directions of one item's kit links on the primary, or null when
 *  no item has `itemId`. */
export const getStockItemKitLinks = async (
  itemId: number,
): Promise<{
  readonly accessories: StockItemAccessory[];
  readonly parents: StockItemAccessory[];
} | null> => {
  const [exists, accessories, parents] = await readBatchPrimary([
    recordsOf(itemsTable).byId(itemId).probe(),
    from(linksTable)
      .where({ parentItemId: itemId })
      .sortedBy("accessoryItemId")
      .everyColumn(),
    from(linksTable)
      .where({ accessoryItemId: itemId })
      .sortedBy("parentItemId")
      .everyColumn(),
  ]);
  return exists.length === 0 ? null : { accessories, parents };
};

const plannedLink = (
  parentName: string,
  accessoryName: string,
  options: KitLinkOptions,
  check: (packedParentId: number | null) => StockAccessoryFailure | null,
): PlannedKitLink => ({
  accessoryName,
  check,
  options,
  parentName,
});

const readPackedParentIdOn = async (
  tx: TxScope,
  accessoryItemId: number,
): Promise<number | null> => {
  const packed = await firstRowOn(
    tx,
    from(linksTable)
      .where({ accessoryItemId, packedInsideParent: 1 })
      .pick("parentItemId"),
  );
  return packed?.parentItemId ?? null;
};

const encodedOptions = (options: KitLinkOptions) => ({
  packedInsideParent: Number(options.packedInsideParent),
  quantityRequired: options.quantityRequired,
  requiredInKit: Number(options.requiredInKit),
});

type EncodedLinkOptions = ReturnType<typeof encodedOptions>;

type PlannedKitLink =
  | { readonly refusal: StockAccessoryFailure }
  | {
      readonly accessoryName: string;
      readonly check: (
        packedParentId: number | null,
      ) => StockAccessoryFailure | null;
      readonly options: KitLinkOptions;
      readonly parentName: string;
    };

const saveKitLink = (
  parentItemId: number,
  accessoryItemId: number,
  verb: "attached" | "updated",
  prepare: (tx: TxScope) => Promise<PlannedKitLink>,
  write: (encoded: EncodedLinkOptions) => Parameters<TxScope["execute"]>[0],
): Promise<Result<StockItemAccessory, StockAccessoryFailure>> =>
  commitLinkWrite({
    kind: "accessory",
    run: async (tx) => {
      const planned = await prepare(tx);
      if ("refusal" in planned) return planned;
      const packedParentId = planned.options.packedInsideParent
        ? await readPackedParentIdOn(tx, accessoryItemId)
        : null;
      const refusal = planned.check(packedParentId);
      if (refusal !== null) return { refusal };
      return {
        itemName: planned.parentName,
        row: { accessoryItemId, parentItemId, ...planned.options },
        targetName: planned.accessoryName,
        write: write(encodedOptions(planned.options)),
      };
    },
    verb,
  });

/** Attach `input.accessoryItemId` to `parentId` inside a write transaction. */
export const attachStockItemAccessory = (
  parentId: number,
  input: KitLinkOptions & { readonly accessoryItemId: number },
): Promise<Result<StockItemAccessory, StockAccessoryFailure>> =>
  saveKitLink(
    parentId,
    input.accessoryItemId,
    "attached",
    async (tx) => {
      const [parents, accessories, ancestors, existing] = await readBatchOn(
        tx,
        [
          itemSummaryQuery(parentId),
          itemSummaryQuery(input.accessoryItemId),
          sql`WITH RECURSIVE ancestor(id) AS (
            VALUES (${parentId})
            UNION
            SELECT link.parent_item_id FROM ancestor
            JOIN stock_item_accessories AS link ON link.accessory_item_id = ancestor.id
          )
          SELECT 1 FROM ancestor WHERE id = ${input.accessoryItemId} LIMIT 1`,
          from(linksTable)
            .where({
              accessoryItemId: input.accessoryItemId,
              parentItemId: parentId,
            })
            .probe(),
        ],
      );
      const pair = requireAttachPair(parents, accessories, "accessory_missing");
      if ("refusal" in pair) return pair;
      const { item: parent, target: accessory } = pair;
      const options: KitLinkOptions = {
        packedInsideParent: input.packedInsideParent,
        quantityRequired: input.quantityRequired,
        requiredInKit: input.requiredInKit,
      };
      return plannedLink(
        parent.name,
        accessory.name,
        options,
        (packedParentId) =>
          attachAccessoryRefusalOrNull({
            accessory,
            alreadyAttached: existing.length > 0,
            options,
            packedParentId,
            parent,
            wouldCreateCycle: ancestors.length > 0,
          }),
      );
    },
    (encoded) =>
      insertInto(linksTable, {
        accessoryItemId: input.accessoryItemId,
        parentItemId: parentId,
        ...encoded,
      }),
  );

/** The fields that an update of one kit link can change. */
export type KitLinkPatch = {
  readonly packedInsideParent?: boolean | undefined;
  readonly quantityRequired?: number | undefined;
  readonly requiredInKit?: boolean | undefined;
};

/** Transactional reader, updater, and detachers for `stock_item_accessories`. */
export const kitLinkOps = pairLinkOps(linksTable, "accessory", (scoped) =>
  scoped.select((link) => ({
    accessoryTrackingMode: link.accessoryItem.trackingMode,
    itemName: link.parentItem.name,
    packedInsideParent: link.packedInsideParent,
    quantityRequired: link.quantityRequired,
    requiredInKit: link.requiredInKit,
    targetName: link.accessoryItem.name,
  })),
);

/** Update the options of an existing kit link inside a write transaction. */
export const updateStockItemAccessory = (
  parentId: number,
  accessoryId: number,
  patch: KitLinkPatch,
): Promise<Result<StockItemAccessory, StockAccessoryFailure>> =>
  saveKitLink(
    parentId,
    accessoryId,
    "updated",
    async (tx) => {
      const stored = await kitLinkOps.read(tx, parentId, accessoryId);
      if (stored === undefined) return { refusal: "notFound" };
      const options: KitLinkOptions = {
        packedInsideParent:
          patch.packedInsideParent ?? stored.packedInsideParent,
        quantityRequired: patch.quantityRequired ?? stored.quantityRequired,
        requiredInKit: patch.requiredInKit ?? stored.requiredInKit,
      };
      return plannedLink(
        stored.itemName,
        stored.targetName,
        options,
        (packedParentId) =>
          updateAccessoryRefusalOrNull({
            accessory: { trackingMode: stored.accessoryTrackingMode },
            options,
            packedParentId,
            parentId,
          }),
      );
    },
    (encoded) => kitLinkOps.update(parentId, accessoryId, encoded),
  );
