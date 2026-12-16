/** Transactional writes for kit and listing links. */

import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import { readBatchPrimary } from "#db/read.ts";
import {
  and,
  type Expr,
  equal,
  greaterThan,
  type Operand,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Joins, Matching, Node, Query, Spec } from "#db/select/shape.ts";
import { type TableHandle, tables } from "#db/select/tables.ts";
import type { RowsStatement, SqlStatement } from "#db/sql.ts";
import { firstRowOn } from "#db/stock/tx-writes.ts";
import { type ColumnName, deleteFrom, update } from "#db/write.ts";
import { byId, fieldById, requiredMapValue } from "#fp";
import { logNameActivity } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { CatalogImpactRefusal } from "#shared/stock/forecast/catalog-impact.ts";
import type { StockItemStatus } from "#shared/stock/machines.ts";
import {
  STOCK_ITEM_ACTIVITY_NAME,
  STOCK_POOL_ACTIVITY_NAME,
  UNIT_QUANTITY,
} from "#shared/stock/primitives.ts";
import type { StatusState } from "#shared/stock/status-machine.ts";
import { verifyIdentifier } from "#shared/validation/confirmation.ts";

/** Query link rows requiring more than 1 unit of `itemId` (concrete or correlated). */
export const multiUnitLinkQuery =
  <Row extends { readonly quantityRequired: Expr<number> }, First>(
    base: Query<Row, First>,
    itemIdOf: (row: Row) => Expr<number>,
  ) =>
  (itemId: Operand<number>) =>
    base.where((row) =>
      and(
        equal(itemIdOf(row), itemId),
        greaterThan(row.quantityRequired, UNIT_QUANTITY),
      ),
    );

/** Read the stock item fields that link rules check inside a transaction. */
export const itemSummaryQuery = (id: number) =>
  from(tables.stock_items)
    .where({ id })
    .pick("id", "name", "status", "trackingMode");

/** Narrow tree columns for location filters and label sheets. */
export const locationTreeQuery = () =>
  from(tables.stock_locations).sortedBy("id").pick("id", "parentId", "path");

/** Record an attach, update, or detach link change in the activity log. */
const logItemLinkActivity = (
  tx: TxScope,
  itemName: string,
  verb: "attached" | "detached" | "updated",
  kind: "accessory" | "listing",
  targetName: string,
  activityName = STOCK_ITEM_ACTIVITY_NAME,
): Promise<unknown> =>
  logNameActivity(activityName)(
    itemName,
    `${verb} ${kind} '${targetName}'`,
    tx,
  );

/** Check that a DELETE confirmation matches the linked record's current name. */
const confirmLinkDetach =
  (confirmation: string | null) =>
  (name: string): "confirmation_mismatch" | null =>
    confirmation !== null && verifyIdentifier(name, confirmation)
      ? null
      : "confirmation_mismatch";

/** Planned write outcome returned by a link-command preparation callback. */
export type PlannedLinkWrite<Row> = {
  readonly itemName: string;
  readonly row: Row;
  readonly targetName: string;
  readonly write: Parameters<TxScope["execute"]>[0];
};

/** Run a planned link write inside a transaction and log the change. */
export const commitLinkWrite = <Row, Failure>(spec: {
  readonly activityName?: string | undefined;
  readonly kind: "accessory" | "listing";
  readonly run: (
    tx: TxScope,
  ) => Promise<{ readonly refusal: Failure } | PlannedLinkWrite<Row>>;
  readonly verb: "attached" | "updated";
}): Promise<Result<Row, Failure>> =>
  withTransaction(async (tx) => {
    const planned = await spec.run(tx);
    if ("refusal" in planned) return errorResult(planned.refusal);
    await tx.execute(planned.write);
    await logItemLinkActivity(
      tx,
      planned.itemName,
      spec.verb,
      spec.kind,
      planned.targetName,
      spec.activityName,
    );
    return okResult(planned.row);
  });

/** Verify that both the stock item and target exist before attaching a link. */
export const requireAttachPair = <Item, Target, Missing extends string>(
  items: readonly Item[],
  targets: readonly Target[],
  missingTarget: Missing,
):
  | { readonly refusal: "notFound" | Missing }
  | { readonly item: Item; readonly target: Target } => {
  const [item] = items;
  if (item === undefined) return { refusal: "notFound" };
  const [target] = targets;
  if (target === undefined) return { refusal: missingTarget };
  return { item, target };
};

/** Minimal location row carrying only id and slash-delimited path. */
export type LocationPathRow = { readonly id: number; readonly path: string };

/** Minimal named choice row carrying only id and display name. */
export type LinkOptionChoice = { readonly id: number; readonly name: string };

/** Minimal stock item row used to build linked-item tables and dropdowns. */
export type StockChoiceItem = StatusState<StockItemStatus> &
  LinkOptionChoice & {
    readonly locationId: number;
    readonly sku: string;
  };

/** Displayed summary columns of one linked stock item row. */
export type StockMemberSummary = StatusState<StockItemStatus> & {
  readonly itemId: number;
  readonly locationPath: string;
  readonly name: string;
  readonly sku: string;
};

/** Resolve linked stock item ids to their displayed summary columns. */
export const stockMemberResolver = (
  items: readonly StockChoiceItem[],
  locations: readonly LocationPathRow[],
) => {
  const itemById = byId(items);
  const pathById = fieldById("path")(locations);
  return <Link>(link: Link, itemId: number): Link & StockMemberSummary => {
    const item = requiredMapValue(itemById, itemId);
    return {
      ...link,
      itemId,
      locationPath: requiredMapValue(pathById, item.locationId),
      name: item.name,
      sku: item.sku,
      status: item.status,
    };
  };
};

type LinkTableName =
  | "stock_item_accessories"
  | "stock_item_listings"
  | "stock_pool_listings";

const bindLinkTable = <
  Name extends LinkTableName,
  const JoinSpec extends Spec,
  ParentKey extends ColumnName<Name>,
  ChildKey extends ColumnName<Name>,
>(
  table: TableHandle<Name>,
  joins: Joins<Name, JoinSpec>,
  keys: readonly [ParentKey, ChildKey],
) => {
  const [parentKey, childKey] = keys;
  const links = from(table);
  const where = (itemId: number, childId: number) =>
    ({ [childKey]: childId, [parentKey]: itemId }) as Matching<Node<Name>> &
      Matching<Node<Name, JoinSpec>>;
  return {
    joined: (itemId: number, childId: number) =>
      from(table, joins).where(where(itemId, childId)),
    links,
    parentKey,
    probe: (itemId: number, childId: number) =>
      links.where(where(itemId, childId)).probe(),
    remove: (itemId: number, childId: number) =>
      deleteFrom(table).where(where(itemId, childId)),
    table,
    update: (
      itemId: number,
      childId: number,
      changes: Parameters<typeof update<Name>>[1],
    ) => update(table, changes).where(where(itemId, childId)),
  };
};

/* jscpd:ignore-start -- static data, not code */
export const linkTableOps = {
  stock_item_accessories: bindLinkTable(
    tables.stock_item_accessories,
    { accessoryItem: {}, parentItem: {} },
    ["parentItemId", "accessoryItemId"],
  ),
  stock_item_listings: bindLinkTable(
    tables.stock_item_listings,
    { listing: {}, stockItem: {} },
    ["stockItemId", "listingId"],
  ),
  stock_pool_listings: bindLinkTable(
    tables.stock_pool_listings,
    { listing: {}, pool: {} },
    ["poolId", "listingId"],
  ),
} as const;
/* jscpd:ignore-end */

export const LINK_ACTIVITY_NAMES: Record<LinkTableName, string> = {
  stock_item_accessories: STOCK_ITEM_ACTIVITY_NAME,
  stock_item_listings: STOCK_ITEM_ACTIVITY_NAME,
  stock_pool_listings: STOCK_POOL_ACTIVITY_NAME,
};

/** Read a parent's child links on primary, or null when the parent is gone. */
export const readParentLinksOnPrimary = async <Link>(
  parentProbe: SqlStatement,
  linksQuery: RowsStatement<Link>,
): Promise<Link[] | null> => {
  const [exists, links] = await readBatchPrimary([parentProbe, linksQuery]);
  return exists.length === 0 ? null : links;
};

/** Selector callback passed to `pairLinkOps` to read one joined link row. */
export type LinkPairSelect<Name extends LinkTableName, Stored> = (
  scoped: ReturnType<(typeof linkTableOps)[Name]["joined"]>,
) => RowsStatement<Stored>;

/** Confirmed detach handler for a parent-to-child stock link pair. */
export type DetachConfirmed<Failure = "notFound" | CatalogImpactRefusal> = (
  parentId: number,
  childId: number,
  confirmation: string | null,
  confirmImpact?: string | undefined,
) => Promise<Result<void, Failure | "confirmation_mismatch">>;

/** Transactional reader, updater, and detachers for one stock link table. */
export type PairLinkOps<Name extends LinkTableName, Stored> = {
  readonly detach: (
    itemId: number,
    childId: number,
    confirmImpact?: string | undefined,
  ) => Promise<Result<void, "notFound" | CatalogImpactRefusal>>;
  readonly detachConfirmed: DetachConfirmed;
  readonly read: (
    tx: TxScope,
    itemId: number,
    childId: number,
  ) => Promise<Stored | undefined>;
  readonly update: (typeof linkTableOps)[Name]["update"];
};

/** Build the transactional pair reader, updater, and plain/confirmed detachers
 *  for one stock link table. */
export const pairLinkOps = <
  Name extends LinkTableName,
  Stored extends { readonly itemName: string; readonly targetName: string },
>(
  table: TableHandle<Name>,
  kind: "accessory" | "listing",
  select: LinkPairSelect<Name, Stored>,
  checkDetach: (
    tx: TxScope,
    itemId: number,
    childId: number,
    stored: Stored | undefined,
    confirmImpact?: string | undefined,
  ) => Promise<CatalogImpactRefusal | null>,
): PairLinkOps<Name, Stored> => {
  const ops = linkTableOps[table.name];
  const activityName = LINK_ACTIVITY_NAMES[table.name];
  const read = (tx: TxScope, itemId: number, childId: number) =>
    firstRowOn(
      tx,
      select(
        ops.joined(itemId, childId) as ReturnType<
          (typeof linkTableOps)[Name]["joined"]
        >,
      ),
    );
  const resolveDetachTargetOn = async (
    tx: TxScope,
    itemId: number,
    childId: number,
  ) => {
    const stored = await read(tx, itemId, childId);
    if (stored !== undefined) return { resolved: stored, stored };
    const exists =
      resultRows(await tx.execute(ops.probe(itemId, childId))).length > 0;
    return exists
      ? {
          resolved: { itemName: `#${itemId}`, targetName: `#${childId}` },
          stored: undefined,
        }
      : null;
  };
  const runDetach = <Failure>(
    itemId: number,
    childId: number,
    refusal: (targetName: string) => Failure | null,
    confirmImpact?: string | undefined,
  ): Promise<Result<void, "notFound" | CatalogImpactRefusal | Failure>> =>
    withTransaction(async (tx) => {
      const found = await resolveDetachTargetOn(tx, itemId, childId);
      if (found === null) return errorResult("notFound" as const);
      const error = refusal(found.resolved.targetName);
      if (error !== null) return errorResult(error);
      const impact = await checkDetach(
        tx,
        itemId,
        childId,
        found.stored,
        confirmImpact,
      );
      if (impact !== null) return errorResult(impact);
      await tx.execute(ops.remove(itemId, childId));
      await logItemLinkActivity(
        tx,
        found.resolved.itemName,
        "detached",
        kind,
        found.resolved.targetName,
        activityName,
      );
      return okResult(undefined);
    });
  return {
    detach: (itemId, childId, confirmImpact) =>
      runDetach<never>(itemId, childId, () => null, confirmImpact),
    detachConfirmed: (itemId, childId, confirmation, confirmImpact) =>
      runDetach(
        itemId,
        childId,
        confirmLinkDetach(confirmation),
        confirmImpact,
      ),
    read,
    update: ops.update as (typeof linkTableOps)[Name]["update"],
  };
};
