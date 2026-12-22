/**
 * Stock item kit accessory link operations (`stock_item_accessories`).
 *
 * Any non-retired stock item can attach to any other as an accessory in a
 * directed acyclic graph. All link checks run inside `withTransaction`, so
 * concurrent writes cannot introduce a cycle or pack one accessory inside
 * two parents.
 */

import { pick } from "@std/collections/pick";
import type { TxScope } from "#db/client.ts";
import { primaryPageRows } from "#db/fill-together.ts";
import { readBatchOn, readBatchPrimary } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import {
  equal,
  inQuery,
  inStatement,
  or,
  type ValuesStatement,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { sql } from "#db/sql.ts";
import { activeHoldsQuery } from "#db/stock/hold-reads.ts";
import { kitIds } from "#db/stock/kit-reads.ts";
import {
  commitLinkWrite,
  hasLinksFor,
  itemSummaryQuery,
  type LocationPathRow,
  multiUnitLinkCheck,
  neededUnits,
  pairLinkOps,
  requireAttachPair,
  type StockChoiceItem,
  type StockMemberSummary,
  stockMemberResolver,
} from "#db/stock/link-writes.ts";
import { onHandQuantity } from "#db/stock/on-hand.ts";
import { firstRowOn } from "#db/stock/revision-writes.ts";
import { insertInto } from "#db/write.ts";
import { byId } from "#fp";
import {
  attachAccessoryRefusalOrNull,
  type KitLinkOptions,
  type StockAccessoryFailure,
  updateAccessoryRefusalOrNull,
} from "#shared/stock/accessories.ts";
import type { LinkResult } from "#shared/stock/catalogue-impact.ts";
import {
  type KitRollup,
  kitAvailability,
  kitRollupFor,
} from "#shared/stock/kit-rollup.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

const linksTable = tables.stock_item_accessories;
const itemsTable = tables.stock_items;

export type StockItemAccessory = DecodedRowOf<"stock_item_accessories">;

/** One linked item on a stock item Overview. */
export type StockItemKitMember = StockItemAccessory & StockMemberSummary;

/** Links in either direction for one stock item. */
export const directKitLinks = (id: number) =>
  from(linksTable).where((link) =>
    or(equal(link.parentItemId, id), equal(link.accessoryItemId, id)),
  );

export const hasKitLinks = hasLinksFor(directKitLinks);

/** Whether any parent link requires more than 1 unit of this accessory. */
export const hasMultiUnitAccessoryLink = multiUnitLinkCheck(
  () => from(linksTable),
  (link) => link.accessoryItemId,
);

/** Capacity checks do not need to decrypt names or SKUs. */
export const STOCK_PHYSICAL_COLUMNS = [
  "heightMm",
  "id",
  "lengthMm",
  "locationId",
  "quantity",
  "status",
  "weightG",
  "widthMm",
] as const;

export const STOCK_MEASURE_COLUMNS = [
  ...STOCK_PHYSICAL_COLUMNS,
  "name",
  "sku",
  "trackingMode",
] as const;

const kitStock = (item: Node<"stock_items">) => ({
  id: item.id,
  quantity: onHandQuantity(item),
  status: item.status,
});

const kitMeasures = (item: Node<"stock_items">) => ({
  ...pick(item, STOCK_MEASURE_COLUMNS),
  ...kitStock(item),
});

/** A kit filter can exclude a required accessory from its own result rows. */
export const kitAccessoryStatusQuery = () =>
  from(itemsTable)
    .where((item) =>
      inQuery(
        item.id,
        from(linksTable).values((link) => link.accessoryItemId),
      ),
    )
    .select(kitStock);

/** Item measurements and labels for kit rollups. */
export const kitItemChoicesQuery = () =>
  from(itemsTable).sortedBy("id").select(kitMeasures);

export const kitHoldsQuery = (
  today: DateString,
  roots: number | ValuesStatement<number>,
) => activeHoldsQuery(today, kitIds(roots, "accessories"));

/** The kit rollup needs descendants. The tables also show direct parents.
 *  Only the Attach form needs ancestors to exclude cycles from its choices. */
export const itemKitReads = (
  id: number,
  canAttach: boolean,
  today: DateString,
) => {
  const descendants = kitIds(id, "accessories");
  const parents = from(linksTable)
    .where({ accessoryItemId: id })
    .values((link) => link.parentItemId);
  const related = from(itemsTable).where((item) =>
    or(inStatement(item.id, descendants), inQuery(item.id, parents)),
  );
  const links = from(linksTable).where((link) =>
    or(
      inStatement(link.parentItemId, descendants),
      canAttach
        ? inStatement(link.accessoryItemId, kitIds(id, "parents"))
        : equal(link.accessoryItemId, id),
    ),
  );
  const locations = from(tables.stock_locations).where((location) =>
    inQuery(
      location.id,
      related.values((item) => item.locationId),
    ),
  );
  return {
    kitHolds: primaryPageRows(
      activeHoldsQuery(
        today,
        related.values((item) => item.id),
      ),
    ),
    links: primaryPageRows(links.everyColumn()),
    locations: primaryPageRows(locations.pick("id", "path")),
    physicalItems: primaryPageRows(related.select(kitMeasures)),
  };
};

export const allKitLinksQuery = () => from(linksTable).everyColumn();

/** Only packed-inside kit links, for location and listing rollups. */
export const packedKitLinksQuery = () =>
  from(linksTable).where({ packedInsideParent: 1 }).everyColumn();

/** Assemble both kit tables of `itemId` from the loaded links, items, and
 *  location paths without extra joins. */
export const kitMembersOf = (
  links: readonly StockItemAccessory[],
  items: readonly StockChoiceItem[],
  locations: readonly LocationPathRow[],
  itemId: number,
): {
  readonly accessories: StockItemKitMember[];
  readonly parents: StockItemKitMember[];
} => {
  const toMember = stockMemberResolver(items, locations);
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

/** Read both directions of one item's kit links and its full kit rollup on
 *  the primary, or null when no item has `itemId`. */
export const getStockItemKitLinks = async (
  itemId: number,
): Promise<{
  readonly accessories: StockItemAccessory[];
  readonly kitRollup: KitRollup;
  readonly parents: StockItemAccessory[];
} | null> => {
  const [exists, items, links, holds] = await readBatchPrimary([
    recordsOf(itemsTable).byId(itemId).probe(),
    kitItemChoicesQuery(),
    allKitLinksQuery(),
    kitHoldsQuery(todayDateInTz(settingsRead.timezone), itemId),
  ]);
  if (exists.length === 0) return null;
  const accessories = links
    .filter((link) => link.parentItemId === itemId)
    .toSorted((a, b) => a.accessoryItemId - b.accessoryItemId);
  const parents = links
    .filter((link) => link.accessoryItemId === itemId)
    .toSorted((a, b) => a.parentItemId - b.parentItemId);
  const kitRollup = kitRollupFor(
    itemId,
    byId(kitAvailability(items, holds)),
    links,
    settingsRead.warehouseReservedReady,
  );
  return { accessories, kitRollup, parents };
};

const plannedLink = (
  parentName: string,
  accessoryName: string,
  options: KitLinkOptions,
  previous: number,
  check: (packedParentId: number | null) => StockAccessoryFailure | null,
): PlannedKitLink => ({
  accessoryName,
  check,
  options,
  parentName,
  previous,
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
      readonly previous: number;
      readonly parentName: string;
    };

const saveKitLink = (
  parentItemId: number,
  accessoryItemId: number,
  verb: "attached" | "updated",
  prepare: (tx: TxScope) => Promise<PlannedKitLink>,
  write: (encoded: EncodedLinkOptions) => Parameters<TxScope["execute"]>[0],
  confirmImpact?: string,
): Promise<LinkResult<StockItemAccessory, StockAccessoryFailure>> =>
  commitLinkWrite({
    childId: accessoryItemId,
    confirmImpact,
    parentId: parentItemId,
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
        previous: planned.previous,
        quantityRequired: neededUnits(planned.options),
        row: { accessoryItemId, parentItemId, ...planned.options },
        targetName: planned.accessoryName,
        write: write(encodedOptions(planned.options)),
      };
    },
    table: linksTable.name,
    verb,
  });

/** Attach `input.accessoryItemId` to `parentId` inside a write transaction. */
export const attachStockItemAccessory = (
  parentId: number,
  input: KitLinkOptions & { readonly accessoryItemId: number },
  confirmImpact?: string,
) =>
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
          sql`SELECT 1 WHERE ${input.accessoryItemId} IN (${kitIds(parentId, "parents")})`,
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
        0,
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
    confirmImpact,
  );

/** The fields that an update of one kit link can change. */
export type KitLinkPatch = {
  readonly packedInsideParent?: boolean | undefined;
  readonly quantityRequired?: number | undefined;
  readonly requiredInKit?: boolean | undefined;
};

/** Transactional reader, updater, and detachers for `stock_item_accessories`. */
export const kitLinkOps = pairLinkOps(
  linksTable,
  { accessoryItem: {}, parentItem: {} },
  (parentItemId, accessoryItemId) => ({ accessoryItemId, parentItemId }),
  (link) => ({
    accessoryTrackingMode: link.accessoryItem.trackingMode,
    itemName: link.parentItem.name,
    packedInsideParent: link.packedInsideParent,
    quantityRequired: link.quantityRequired,
    requiredInKit: link.requiredInKit,
    targetName: link.accessoryItem.name,
  }),
);

/** Update the options of an existing kit link inside a write transaction. */
export const updateStockItemAccessory = (
  parentId: number,
  accessoryId: number,
  patch: KitLinkPatch,
  confirmImpact?: string,
) =>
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
        neededUnits(stored),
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
    confirmImpact,
  );
