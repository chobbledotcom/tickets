/**
 * Stock item kit accessory link operations (`stock_item_accessories`).
 *
 * Any non-retired stock item can attach to any other as an accessory in a
 * directed acyclic graph. All link checks run inside `withTransaction`, so
 * concurrent writes cannot introduce a cycle or pack one accessory inside
 * two parents.
 */

import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import { readBatchPrimary } from "#db/read.ts";
import { existsOn, recordsOf } from "#db/record-table.ts";
import { and, equal, greaterThan, or } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { firstRowOn } from "#db/stock/revision-writes.ts";
import { deleteFrom, insertInto, update } from "#db/write.ts";
import { requiredMapValue } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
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

/** Every link in the kit graph, for assembling panels and cycle checks. */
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
  const pathById = new Map(locations.map((loc) => [loc.id, loc.path]));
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

const readItemSummaryOn = (tx: TxScope, id: number) =>
  firstRowOn(
    tx,
    from(itemsTable).where({ id }).pick("id", "status", "trackingMode"),
  );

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

const encodeFlag = (flag: boolean): number => (flag ? 1 : 0);

const encodedOptions = (options: KitLinkOptions) => ({
  packedInsideParent: encodeFlag(options.packedInsideParent),
  quantityRequired: options.quantityRequired,
  requiredInKit: encodeFlag(options.requiredInKit),
});

type EncodedLinkOptions = ReturnType<typeof encodedOptions>;

type PlannedKitLink =
  | { readonly refusal: StockAccessoryFailure }
  | {
      readonly options: KitLinkOptions;
      readonly refusal: StockAccessoryFailure | null;
    };

const saveKitLink = (
  parentItemId: number,
  accessoryItemId: number,
  prepare: (
    tx: TxScope,
    packedParentId: number | null,
  ) => Promise<PlannedKitLink>,
  write: (encoded: EncodedLinkOptions) => Parameters<TxScope["execute"]>[0],
): Promise<Result<StockItemAccessory, StockAccessoryFailure>> =>
  withTransaction(async (tx) => {
    const packedParentId = await readPackedParentIdOn(tx, accessoryItemId);
    const planned = await prepare(tx, packedParentId);
    if (planned.refusal !== null) return errorResult(planned.refusal);
    await tx.execute(write(encodedOptions(planned.options)));
    return okResult({ accessoryItemId, parentItemId, ...planned.options });
  });

/** Attach `input.accessoryItemId` to `parentId` inside a write transaction. */
export const attachStockItemAccessory = (
  parentId: number,
  input: KitLinkOptions & { readonly accessoryItemId: number },
): Promise<Result<StockItemAccessory, StockAccessoryFailure>> =>
  saveKitLink(
    parentId,
    input.accessoryItemId,
    async (tx, packedParentId) => {
      const parent = (await readItemSummaryOn(tx, parentId)) ?? null;
      const accessory =
        (await readItemSummaryOn(tx, input.accessoryItemId)) ?? null;
      const edges = resultRows(
        await tx.execute(
          from(linksTable).pick("accessoryItemId", "parentItemId"),
        ),
      );
      const options: KitLinkOptions = {
        packedInsideParent: input.packedInsideParent,
        quantityRequired: input.quantityRequired,
        requiredInKit: input.requiredInKit,
      };
      return {
        options,
        refusal: attachAccessoryRefusalOrNull({
          accessory,
          edges,
          options,
          packedParentId,
          parent,
        }),
      };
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

/** Update the options of an existing kit link inside a write transaction. */
export const updateStockItemAccessory = (
  parentId: number,
  accessoryId: number,
  patch: KitLinkPatch,
): Promise<Result<StockItemAccessory, StockAccessoryFailure>> =>
  saveKitLink(
    parentId,
    accessoryId,
    async (tx, packedParentId) => {
      const stored = await firstRowOn(
        tx,
        from(linksTable)
          .where({ accessoryItemId: accessoryId, parentItemId: parentId })
          .everyColumn(),
      );
      if (stored === undefined) return { refusal: "notFound" };
      const accessory = requireValue(
        await readItemSummaryOn(tx, accessoryId),
        `Linked accessory ${accessoryId} is missing from stock_items`,
      );
      const options: KitLinkOptions = {
        packedInsideParent:
          patch.packedInsideParent ?? stored.packedInsideParent,
        quantityRequired: patch.quantityRequired ?? stored.quantityRequired,
        requiredInKit: patch.requiredInKit ?? stored.requiredInKit,
      };
      return {
        options,
        refusal: updateAccessoryRefusalOrNull({
          accessory,
          options,
          packedParentId,
          parentId,
        }),
      };
    },
    (encoded) =>
      update(linksTable, encoded).where({
        accessoryItemId: accessoryId,
        parentItemId: parentId,
      }),
  );

/** Detach one kit link. Returns `notFound` when the link does not exist. */
export const detachStockItemAccessory = (
  parentId: number,
  accessoryId: number,
): Promise<Result<void, "notFound">> =>
  withTransaction(async (tx) => {
    const deleted = resultRows(
      await tx.execute(
        deleteFrom(linksTable)
          .where({ accessoryItemId: accessoryId, parentItemId: parentId })
          .returning("parentItemId"),
      ),
    );
    return deleted.length === 0
      ? errorResult("notFound" as const)
      : okResult(undefined);
  });
