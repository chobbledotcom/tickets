/** Link writes and their activity entries share one transaction. */

import { type TxScope, withTransaction } from "#db/client.ts";
import { existsOn } from "#db/record-table.ts";
import { and, type Expr, equal, greaterThan } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Joins, Node, Query, Selection, Spec } from "#db/select/shape.ts";
import { type TableHandle, tables } from "#db/select/tables.ts";
import { checkImpactOn } from "#db/stock/catalogue-impact.ts";
import { firstRowOn } from "#db/stock/revision-writes.ts";
import { deleteFrom, update } from "#db/write.ts";
import { requiredMapValue } from "#fp";
import { logNameActivity } from "#shared/rest/record.ts";
import { errorResult, okResult } from "#shared/result.ts";
import type { LinkResult } from "#shared/stock/catalogue-impact.ts";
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

const linkActivity = {
  stock_item_accessories: [STOCK_ITEM_ACTIVITY_NAME, "accessory"],
  stock_item_listings: [STOCK_ITEM_ACTIVITY_NAME, "listing"],
  stock_pool_listings: [STOCK_POOL_ACTIVITY_NAME, "listing"],
} as const;
type LinkTableName = keyof typeof linkActivity;

/** Record an attach, update, or detach link change in the activity log. */
const logLinkActivity = (
  tx: TxScope,
  itemName: string,
  verb: "attached" | "detached" | "updated",
  table: LinkTableName,
  targetName: string,
): Promise<unknown> => {
  const [parent, kind] = linkActivity[table];
  return logNameActivity(parent)(
    itemName,
    `${verb} ${kind} '${targetName}'`,
    tx,
  );
};

/** Check that a DELETE confirmation matches the linked record's current name. */
const confirmLinkDetach =
  (confirmation: string | null) =>
  (name: string): "confirmation_mismatch" | null =>
    confirmation !== null && verifyIdentifier(name, confirmation)
      ? null
      : "confirmation_mismatch";

export const neededUnits = (row: {
  quantityRequired: number;
  requiredInKit?: boolean;
}) => (row.requiredInKit === false ? 0 : row.quantityRequired);

/** Run a planned link write inside a transaction and log the change. */
export const commitLinkWrite = <Row, Failure extends string>(spec: {
  readonly table: LinkTableName;
  readonly parentId: number;
  readonly childId: number;
  readonly confirmImpact: string | undefined;
  readonly run: (tx: TxScope) => Promise<
    | { readonly refusal: Failure }
    | {
        readonly itemName: string;
        readonly previous: number;
        readonly quantityRequired: number;
        readonly row: Row;
        readonly targetName: string;
        readonly write: Parameters<TxScope["execute"]>[0];
      }
  >;
  readonly verb: "attached" | "updated" | "detached";
}): Promise<LinkResult<Row, Failure>> =>
  withTransaction(async (tx) => {
    const planned = await spec.run(tx);
    if ("refusal" in planned) return errorResult(planned.refusal);
    const { table, parentId, childId, confirmImpact } = spec;
    const impact = await checkImpactOn(
      tx,
      { childId, parentId, quantityRequired: planned.quantityRequired, table },
      planned.previous,
      planned.itemName,
      confirmImpact,
    );
    if (impact === "count_overflow") return errorResult(impact);
    if (impact) {
      const { itemName, targetName, quantityRequired } = planned;
      return errorResult({
        ...impact,
        itemName,
        quantityRequired,
        table,
        targetName,
      });
    }
    await tx.execute(planned.write);
    await logLinkActivity(
      tx,
      planned.itemName,
      spec.verb,
      spec.table,
      planned.targetName,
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

type LinkUpdate<Name extends LinkTableName> = (
  itemId: number,
  childId: number,
  changes: Parameters<typeof update<Name>>[1],
) => ReturnType<ReturnType<typeof update<Name>>["where"]>;

/** Bind reads, updates and both detach commands to the same pair of IDs. */
export const pairLinkOps = <
  Name extends LinkTableName,
  const JoinSpec extends Spec,
  Picked extends Selection & {
    itemName: Expr<string>;
    targetName: Expr<string>;
    quantityRequired: Expr<number>;
  },
>(
  table: TableHandle<Name>,
  joins: Joins<Name, JoinSpec>,
  where: (
    itemId: number,
    childId: number,
  ) => Parameters<ReturnType<typeof deleteFrom<Name>>["where"]>[0] &
    Parameters<ReturnType<typeof from<Name, JoinSpec>>["where"]>[0],
  select: (link: Node<Name, JoinSpec>) => Picked,
) => {
  const change: LinkUpdate<Name> = (id, childId, changes) =>
    update(table, changes).where(where(id, childId));

  const read = (tx: TxScope, id: number, childId: number) =>
    firstRowOn(tx, from(table, joins).where(where(id, childId)).select(select));
  const runDetach = <Failure extends string>(
    itemId: number,
    childId: number,
    refusal: (targetName: string) => Failure | null,
    confirmImpact?: string,
  ) =>
    commitLinkWrite<void, "notFound" | Failure>({
      childId,
      confirmImpact,
      parentId: itemId,
      run: async (tx) => {
        const stored = await read(tx, itemId, childId);
        if (stored === undefined) return { refusal: "notFound" };
        const error = refusal(stored.targetName);
        if (error !== null) return { refusal: error };
        return {
          itemName: stored.itemName,
          previous: neededUnits(stored),
          quantityRequired: 0,
          row: undefined,
          targetName: stored.targetName,
          write: deleteFrom(table).where(where(itemId, childId)),
        };
      },
      table: table.name,
      verb: "detached",
    });
  return {
    detach: (itemId: number, childId: number, confirmImpact?: string) =>
      runDetach<never>(itemId, childId, () => null, confirmImpact),
    detachConfirmed: (
      itemId: number,
      childId: number,
      confirmation: string | null,
      confirmImpact?: string,
    ) =>
      runDetach(
        itemId,
        childId,
        confirmLinkDetach(confirmation),
        confirmImpact,
      ),
    read,
    update: change,
  };
};
