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
import {
  equal,
  inQuery,
  inStatement,
  literal,
  type Operand,
  or,
  type ValuesStatement,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { sql } from "#db/sql.ts";
import {
  checkedOutMapOf,
  checkedOutQuantitiesQuery,
} from "#db/stock/allocations/on-hand.ts";
import { checkCatalogImpactOn } from "#db/stock/forecast/catalog-impact.ts";
import { allKitLinksQuery } from "#db/stock/forecast/catalog-reads.ts";
import { activeHoldsQuery } from "#db/stock/hold-reads.ts";
import { directKitDirections } from "#db/stock/kit-members.ts";
import {
  type EncodedLinkOptions,
  encodedOptions,
  type PlannedKitLink,
  packedParentIdIn,
} from "#db/stock/link-options.ts";
import {
  commitLinkWrite,
  itemSummaryQuery,
  linkTableOps,
  multiUnitLinkQuery,
  pairLinkOps,
  requireAttachPair,
} from "#db/stock/link-writes.ts";
import { insertInto } from "#db/write.ts";
import { byId } from "#fp";
import type { Result } from "#shared/result.ts";
import {
  ancestorsOf,
  attachAccessoryRefusalOrNull,
  type KitLinkOptions,
  type StockAccessoryFailure,
  updateAccessoryRefusalOrNull,
} from "#shared/stock/accessories.ts";
import type { StockMeasureItem } from "#shared/stock/calculators.ts";
import type { CatalogImpactRefusal } from "#shared/stock/forecast/catalog-impact.ts";
import type { HeldStock } from "#shared/stock/holds.ts";
import {
  KitQuantityOverflow,
  type KitRollup,
  kitAvailability,
  kitRollupFor,
  overflowKitRollup,
  readKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

const linksTable = tables.stock_item_accessories;
const itemsTable = tables.stock_items;

type StockItemAccessory = DecodedRowOf<"stock_item_accessories">;

/** Links in either direction for one stock item (concrete or correlated id). */
export const directKitLinks = (id: Operand<number>) =>
  from(linksTable).where((link) =>
    or(equal(link.parentItemId, id), equal(link.accessoryItemId, id)),
  );

/** Kit links requiring more than 1 unit of an accessory (concrete or correlated id). */
export const multiUnitAccessoryLinkQuery = multiUnitLinkQuery(
  from(linksTable),
  (link) => link.accessoryItemId,
);

/** Plaintext physical columns read by capacity calculators (no encrypted labels). */
export const STOCK_PHYSICAL_COLUMNS = [
  "heightMm",
  "id",
  "lengthMm",
  "locationId",
  "quantity",
  "status",
  "trackingMode",
  "weightG",
  "widthMm",
] as const;

/** Narrow columns read by stock measurement calculators and kit rollups. */
export const STOCK_MEASURE_COLUMNS = [
  ...STOCK_PHYSICAL_COLUMNS,
  "name",
  "sku",
] as const;

/** The roots and every item that their kits reach in one direction. */
export const kitIds = (
  roots: number | ValuesStatement<number>,
  direction: "parents" | "accessories" | "required",
) => {
  const parent = sql`link.parent_item_id`;
  const accessory = sql`link.accessory_item_id`;
  const up = direction === "parents";
  return sql`WITH RECURSIVE kit(id) AS (
    ${typeof roots === "number" ? sql`VALUES (${roots})` : roots}
    UNION
    SELECT ${up ? parent : accessory} FROM stock_item_accessories AS link
    JOIN kit ON ${up ? accessory : parent} = kit.id
    ${direction === "required" ? sql`WHERE link.required_in_kit = 1` : sql``}
  ) SELECT id FROM kit`;
};

/** All kit links reachable downward from `rootId` (scoped via recursive CTE). */
export const kitDescendantLinksQuery = (rootId: number) =>
  from(linksTable)
    .where((link) =>
      inStatement(link.parentItemId, kitIds(rootId, "accessories")),
    )
    .everyColumn();

/** A kit filter can exclude a required accessory from its own result rows. */
export const kitAccessoryStatusQuery = () =>
  from(itemsTable)
    .where((item) =>
      inQuery(
        item.id,
        from(linksTable).values((link) => link.accessoryItemId),
      ),
    )
    .pick("id", "quantity", "status", "trackingMode");

export const kitHoldsQuery = (
  today: DateString,
  roots: number | ValuesStatement<number>,
) => activeHoldsQuery(today, kitIds(roots, "accessories"));

const itemKitQueries = (
  id: number,
  options: {
    readonly includeParents: boolean;
    readonly parentLinks: "ancestors" | "direct" | "none";
  },
) => {
  const descendants = kitIds(id, "accessories");
  const parents = from(linksTable)
    .where({ accessoryItemId: id })
    .values((link) => link.parentItemId);
  const related = from(itemsTable).where((item) =>
    options.includeParents
      ? or(inStatement(item.id, descendants), inQuery(item.id, parents))
      : inStatement(item.id, descendants),
  );
  const links = from(linksTable).where((link) => {
    const downward = inStatement(link.parentItemId, descendants);
    if (options.parentLinks === "none") return downward;
    return or(
      downward,
      options.parentLinks === "ancestors"
        ? inStatement(link.accessoryItemId, kitIds(id, "parents"))
        : equal(link.accessoryItemId, id),
    );
  });
  return { descendants, links, related };
};

const kitItemReadQueries = (
  queries: ReturnType<typeof itemKitQueries>,
  today: DateString,
) => ({
  checkedOut: checkedOutQuantitiesQuery(queries.descendants),
  holds: activeHoldsQuery(
    today,
    queries.related.values((item) => item.id),
  ),
  items: queries.related.pick(...STOCK_MEASURE_COLUMNS),
  links: queries.links.everyColumn(),
});

/** The kit rollup needs descendants. Overview tables also show direct parents
 *  (and ancestors when the Attach form must exclude cycles). Scanner inspect
 *  passes `includeParents = false` to skip parent items and links. */
export const itemKitReads = (
  id: number,
  canAttach: boolean,
  today: DateString,
  includeParents = true,
) => {
  const queries = itemKitQueries(id, {
    includeParents,
    parentLinks: includeParents ? (canAttach ? "ancestors" : "direct") : "none",
  });
  const locations = from(tables.stock_locations).where((location) =>
    inQuery(
      location.id,
      queries.related.values((item) => item.locationId),
    ),
  );
  const kit = kitItemReadQueries(queries, today);
  return [
    kit.items,
    kit.links,
    locations.pick("id", "path"),
    kit.checkedOut,
    kit.holds,
  ] as const;
};

/** Only packed-inside kit links, for location and listing rollups. */
export const packedKitLinksQuery = (
  accessoryItemIds?: ValuesStatement<number>,
) =>
  from(linksTable)
    .where((link) => [
      // Literal matches `idx_stock_item_accessories_packed`.
      equal(link.packedInsideParent, literal(1)),
      accessoryItemIds === undefined ||
        inQuery(link.accessoryItemId, accessoryItemIds),
    ])
    .everyColumn();

/** Assemble `byId`, checked-out map, and `kitRollup` from `itemKitReads` rows. */
export const assembleItemKit = <Item extends StockMeasureItem>(
  itemId: number,
  items: readonly Item[],
  links: readonly StockItemAccessory[],
  checkedOut: Parameters<typeof checkedOutMapOf>[0],
  holds: readonly HeldStock[],
) => {
  const itemById = byId(kitAvailability(items, holds));
  const outByItem = checkedOutMapOf(checkedOut);
  const counted = readKitQuantity(() =>
    kitRollupFor(
      itemId,
      itemById,
      links,
      settingsRead.warehouseReservedReady,
      outByItem,
    ),
  );
  const kitRollup =
    counted instanceof KitQuantityOverflow ? overflowKitRollup() : counted;
  return { itemById, kitRollup, outByItem };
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
  const today = todayDateInTz(settingsRead.timezone);
  const queries = itemKitQueries(itemId, {
    includeParents: false,
    parentLinks: "direct",
  });
  const kit = kitItemReadQueries(queries, today);
  const [items, kitLinks, checkedOut, holds] = await readBatchPrimary([
    kit.items,
    kit.links,
    kit.checkedOut,
    kit.holds,
  ]);
  if (items.length === 0) return null;
  const { kitRollup } = assembleItemKit(
    itemId,
    items,
    kitLinks,
    checkedOut,
    holds,
  );
  return { ...directKitDirections(kitLinks, itemId), kitRollup };
};

const saveKitLink = (
  parentItemId: number,
  accessoryItemId: number,
  verb: "attached" | "updated",
  confirmImpact: string | undefined,
  prepare: (tx: TxScope) => Promise<PlannedKitLink>,
  write: (encoded: EncodedLinkOptions) => Parameters<TxScope["execute"]>[0],
): Promise<
  Result<StockItemAccessory, StockAccessoryFailure | CatalogImpactRefusal>
> =>
  commitLinkWrite({
    kind: "accessory",
    run: async (tx) => {
      const planned = await prepare(tx);
      if (!("options" in planned)) return planned;
      if (planned.refusal !== null) return { refusal: planned.refusal };
      if (planned.checkImpact) {
        const impact = await checkCatalogImpactOn(
          tx,
          {
            accessoryItemId,
            kind: "kit_save",
            parentItemId,
            quantityRequired: planned.options.quantityRequired,
            requiredInKit: planned.options.requiredInKit,
          },
          confirmImpact,
        );
        if (impact !== null) return { refusal: impact };
      }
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
  input: KitLinkOptions & {
    readonly accessoryItemId: number;
    readonly confirmImpact?: string | undefined;
  },
): Promise<
  Result<StockItemAccessory, StockAccessoryFailure | CatalogImpactRefusal>
> =>
  saveKitLink(
    parentId,
    input.accessoryItemId,
    "attached",
    input.confirmImpact,
    async (tx) => {
      const [parents, accessories, existingEdges] = await readBatchOn(tx, [
        itemSummaryQuery(parentId),
        itemSummaryQuery(input.accessoryItemId),
        allKitLinksQuery(),
      ]);
      const pair = requireAttachPair(parents, accessories, "accessory_missing");
      if ("refusal" in pair) return pair;
      const { item: parent, target: accessory } = pair;
      const options: KitLinkOptions = {
        packedInsideParent: input.packedInsideParent,
        quantityRequired: input.quantityRequired,
        requiredInKit: input.requiredInKit,
      };
      const alreadyAttached = existingEdges.some(
        (edge) =>
          edge.parentItemId === parentId &&
          edge.accessoryItemId === input.accessoryItemId,
      );
      return {
        accessoryName: accessory.name,
        checkImpact: options.requiredInKit,
        options,
        parentName: parent.name,
        refusal: attachAccessoryRefusalOrNull({
          accessory,
          alreadyAttached,
          options,
          packedParentId: packedParentIdIn(
            existingEdges,
            input.accessoryItemId,
          ),
          parent,
          wouldCreateCycle: ancestorsOf(existingEdges, parentId).has(
            input.accessoryItemId,
          ),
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
type KitLinkPatch = {
  readonly confirmImpact?: string | undefined;
  readonly packedInsideParent?: boolean | undefined;
  readonly quantityRequired?: number | undefined;
  readonly requiredInKit?: boolean | undefined;
};

const kitLinkRowSelect = (
  scoped: ReturnType<typeof linkTableOps.stock_item_accessories.joined>,
) =>
  scoped.select((link) => ({
    accessoryTrackingMode: link.accessoryItem.trackingMode,
    itemName: link.parentItem.name,
    packedInsideParent: link.packedInsideParent,
    quantityRequired: link.quantityRequired,
    requiredInKit: link.requiredInKit,
    targetName: link.accessoryItem.name,
  }));

/** Transactional reader, updater, and detachers for `stock_item_accessories`. */
export const kitLinkOps = pairLinkOps(
  linksTable,
  "accessory",
  kitLinkRowSelect,
  (tx, parentItemId, accessoryItemId, stored, confirmImpact) =>
    stored?.requiredInKit === false
      ? Promise.resolve(null)
      : checkCatalogImpactOn(
          tx,
          { accessoryItemId, kind: "kit_detach", parentItemId },
          confirmImpact,
        ),
);

/** Update the options of an existing kit link inside a write transaction. */
export const updateStockItemAccessory = (
  parentId: number,
  accessoryId: number,
  patch: KitLinkPatch,
): Promise<
  Result<StockItemAccessory, StockAccessoryFailure | CatalogImpactRefusal>
> =>
  saveKitLink(
    parentId,
    accessoryId,
    "updated",
    patch.confirmImpact,
    async (tx) => {
      const [[stored], existingEdges] = await readBatchOn(tx, [
        kitLinkRowSelect(
          linkTableOps.stock_item_accessories.joined(parentId, accessoryId),
        ),
        allKitLinksQuery(),
      ]);
      if (stored === undefined) return { refusal: "notFound" };
      const options: KitLinkOptions = {
        packedInsideParent:
          patch.packedInsideParent ?? stored.packedInsideParent,
        quantityRequired: patch.quantityRequired ?? stored.quantityRequired,
        requiredInKit: patch.requiredInKit ?? stored.requiredInKit,
      };
      return {
        accessoryName: stored.targetName,
        checkImpact: stored.requiredInKit || options.requiredInKit,
        options,
        parentName: stored.itemName,
        refusal: updateAccessoryRefusalOrNull({
          accessory: { trackingMode: stored.accessoryTrackingMode },
          options,
          packedParentId: packedParentIdIn(existingEdges, accessoryId),
          parentId,
        }),
      };
    },
    (encoded) => kitLinkOps.update(parentId, accessoryId, encoded),
  );
