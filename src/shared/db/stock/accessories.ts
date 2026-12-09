/**
 * Stock item kit accessory link operations (`stock_item_accessories`).
 *
 * Any non-retired stock item can attach to any other as an accessory in a
 * directed acyclic graph. All link checks run inside `withTransaction`, so
 * concurrent writes cannot introduce a cycle or pack one accessory inside
 * two parents.
 */

import { type TxScope, withTransaction } from "#db/client.ts";
import { readBatchOn, readBatchPrimary } from "#db/read.ts";
import { existsOn, recordsOf } from "#db/record-table.ts";
import { and, equal, greaterThan, or } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { firstRowOn } from "#db/stock/revision-writes.ts";
import { deleteFrom, insertInto, update } from "#db/write.ts";
import { requiredMapValue } from "#fp";
import { logNameActivity } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  attachAccessoryRefusalOrNull,
  type KitLinkOptions,
  type StockAccessoryFailure,
  updateAccessoryRefusalOrNull,
} from "#shared/stock/accessories.ts";
import type { StockItemStatus } from "#shared/stock/machines.ts";
import {
  STOCK_ITEM_ACTIVITY_NAME,
  UNIT_QUANTITY,
} from "#shared/stock/primitives.ts";
import type { StatusState } from "#shared/stock/status-machine.ts";
import { verifyIdentifier } from "#shared/validation/confirmation.ts";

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

const itemSummaryQuery = (id: number) =>
  from(itemsTable).where({ id }).pick("id", "name", "status", "trackingMode");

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

const logKitActivity = (
  tx: TxScope,
  parentName: string,
  verb: "attached" | "detached" | "updated",
  accessoryName: string,
): Promise<unknown> =>
  logNameActivity(STOCK_ITEM_ACTIVITY_NAME)(
    parentName,
    `${verb} accessory '${accessoryName}'`,
    tx,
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
  withTransaction(async (tx) => {
    const planned = await prepare(tx);
    if ("refusal" in planned) return errorResult(planned.refusal);
    const packedParentId = planned.options.packedInsideParent
      ? await readPackedParentIdOn(tx, accessoryItemId)
      : null;
    const refusal = planned.check(packedParentId);
    if (refusal !== null) return errorResult(refusal);
    await tx.execute(write(encodedOptions(planned.options)));
    await logKitActivity(tx, planned.parentName, verb, planned.accessoryName);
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
      const [parent] = parents;
      if (parent === undefined) return { refusal: "notFound" };
      const [accessory] = accessories;
      if (accessory === undefined) return { refusal: "accessory_missing" };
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

const readKitLinkOn = (
  tx: TxScope,
  parentItemId: number,
  accessoryItemId: number,
) =>
  firstRowOn(
    tx,
    from(linksTable, { accessoryItem: {}, parentItem: {} })
      .where({ accessoryItemId, parentItemId })
      .select((link) => ({
        accessoryName: link.accessoryItem.name,
        accessoryTrackingMode: link.accessoryItem.trackingMode,
        packedInsideParent: link.packedInsideParent,
        parentName: link.parentItem.name,
        quantityRequired: link.quantityRequired,
        requiredInKit: link.requiredInKit,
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
      const stored = await readKitLinkOn(tx, parentId, accessoryId);
      if (stored === undefined) return { refusal: "notFound" };
      const options: KitLinkOptions = {
        packedInsideParent:
          patch.packedInsideParent ?? stored.packedInsideParent,
        quantityRequired: patch.quantityRequired ?? stored.quantityRequired,
        requiredInKit: patch.requiredInKit ?? stored.requiredInKit,
      };
      return plannedLink(
        stored.parentName,
        stored.accessoryName,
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
    (encoded) =>
      update(linksTable, encoded).where({
        accessoryItemId: accessoryId,
        parentItemId: parentId,
      }),
  );

const detachKitLink = <Failure extends string>(
  parentItemId: number,
  accessoryItemId: number,
  refusal: (accessoryName: string) => Failure | null,
): Promise<Result<void, "notFound" | Failure>> =>
  withTransaction(async (tx) => {
    const stored = await readKitLinkOn(tx, parentItemId, accessoryItemId);
    if (stored === undefined) return errorResult("notFound" as const);
    const error = refusal(stored.accessoryName);
    if (error !== null) return errorResult(error);
    await tx.execute(
      deleteFrom(linksTable).where({ accessoryItemId, parentItemId }),
    );
    await logKitActivity(
      tx,
      stored.parentName,
      "detached",
      stored.accessoryName,
    );
    return okResult(undefined);
  });

/** Detach one link from the kit. */
export const detachStockItemAccessory = (
  parentId: number,
  accessoryId: number,
): Promise<Result<void, "notFound">> =>
  detachKitLink<never>(parentId, accessoryId, () => null);

/** Detach one link only if the submitted name matches the linked accessory. */
export const detachStockItemAccessoryConfirmed = (
  parentId: number,
  accessoryId: number,
  confirmation: string | null,
): Promise<Result<void, "notFound" | "confirmation_mismatch">> =>
  detachKitLink(parentId, accessoryId, (name) =>
    confirmation !== null && verifyIdentifier(name, confirmation)
      ? null
      : "confirmation_mismatch",
  );
