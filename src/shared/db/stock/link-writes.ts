/** Transactional writes for kit and listing links. */

import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import { readBatchPrimary } from "#db/read.ts";
import { existsOn } from "#db/record-table.ts";
import { and, type Expr, equal, greaterThan } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Joins, Matching, Node, Query, Spec } from "#db/select/shape.ts";
import { type TableHandle, tables } from "#db/select/tables.ts";
import type { RowsStatement, SqlStatement } from "#db/sql.ts";
import { firstRowOn } from "#db/stock/revision-writes.ts";
import { type ColumnName, deleteFrom, update } from "#db/write.ts";
import { requiredMapValue } from "#fp";
import { logNameActivity } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { StockItemStatus } from "#shared/stock/machines.ts";
import {
  STOCK_ITEM_ACTIVITY_NAME,
  STOCK_POOL_ACTIVITY_NAME,
  UNIT_QUANTITY,
} from "#shared/stock/primitives.ts";
import type { StatusState } from "#shared/stock/status-machine.ts";
import { verifyIdentifier } from "#shared/validation/confirmation.ts";

export const hasLinksFor =
  (links: (id: number) => Query<unknown, never>) =>
  (tx: TxScope, id: number): Promise<boolean> =>
    existsOn(tx, links(id));

/** A link that needs several units prevents a change to single-unit stock. */
export const multiUnitLinkCheck = <
  Row extends { quantityRequired: Expr<number> },
  First,
>(
  links: () => Query<Row, First>,
  itemId: (row: Row) => Expr<number>,
) =>
  hasLinksFor((id) =>
    links().where((row) =>
      and(
        equal(itemId(row), id),
        greaterThan(row.quantityRequired, UNIT_QUANTITY),
      ),
    ),
  );

/** Read the stock item fields that link rules check inside a transaction. */
export const itemSummaryQuery = (id: number) =>
  from(tables.stock_items)
    .where({ id })
    .pick("id", "name", "status", "trackingMode");

/** Record an attach, update, or detach link change in the activity log. */
export const logItemLinkActivity = (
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
export const commitLinkWrite = <Row, Failure extends string>(spec: {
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
export type StockChoiceItem = StatusState<StockItemStatus> & {
  readonly id: number;
  readonly locationId: number;
  readonly name: string;
  readonly sku: string;
};

/** Index location rows by id to their slash-delimited path. */
const locationPathsById = (
  locations: readonly LocationPathRow[],
): ReadonlyMap<number, string> =>
  new Map(locations.map((location) => [location.id, location.path]));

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
  const itemById = new Map(items.map((item) => [item.id, item]));
  const pathById = locationPathsById(locations);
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
    childKey,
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
export type DetachConfirmed<Failure extends string = "notFound"> = (
  parentId: number,
  childId: number,
  confirmation: string | null,
) => Promise<Result<void, Failure | "confirmation_mismatch">>;

/** Transactional reader, updater, and detachers for one stock link table. */
export type PairLinkOps<Name extends LinkTableName, Stored> = {
  readonly detach: (
    itemId: number,
    childId: number,
  ) => Promise<Result<void, "notFound">>;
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
  const runDetach = <Failure extends string>(
    itemId: number,
    childId: number,
    refusal: (targetName: string) => Failure | null,
  ): Promise<Result<void, "notFound" | Failure>> =>
    withTransaction(async (tx) => {
      const stored = await read(tx, itemId, childId);
      const resolved =
        stored ??
        (resultRows(await tx.execute(ops.probe(itemId, childId))).length > 0
          ? { itemName: `#${itemId}`, targetName: `#${childId}` }
          : undefined);
      if (resolved === undefined) return errorResult("notFound" as const);
      const error = refusal(resolved.targetName);
      if (error !== null) return errorResult(error);
      await tx.execute(ops.remove(itemId, childId));
      await logItemLinkActivity(
        tx,
        resolved.itemName,
        "detached",
        kind,
        resolved.targetName,
        activityName,
      );
      return okResult(undefined);
    });
  return {
    detach: (
      itemId: number,
      childId: number,
    ): Promise<Result<void, "notFound">> =>
      runDetach<never>(itemId, childId, () => null),
    detachConfirmed: (
      itemId: number,
      childId: number,
      confirmation: string | null,
    ): Promise<Result<void, "notFound" | "confirmation_mismatch">> =>
      runDetach(itemId, childId, confirmLinkDetach(confirmation)),
    read,
    update: ops.update as (typeof linkTableOps)[Name]["update"],
  };
};
