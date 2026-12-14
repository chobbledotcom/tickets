/** Stock item and pool links to listings. */

import { pick } from "@std/collections";
import type { TxScope } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { type Expr, equal, equalIf } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Query, Selection } from "#db/select/shape.ts";
import {
  type DecodedRowOf,
  type TableHandle,
  type TableWithId,
  tables,
} from "#db/select/tables.ts";
import type { RowsStatement, SqlStatement } from "#db/sql.ts";
import { allKitLinksQuery } from "#db/stock/accessories.ts";
import {
  commitLinkWrite,
  LINK_ACTIVITY_NAMES,
  type LinkPairSelect,
  linkTableOps,
  type PlannedLinkWrite,
  pairLinkOps,
  readParentLinksOnPrimary,
  requireAttachPair,
} from "#db/stock/link-writes.ts";
import { type ColumnName, insertInto, type NewValues } from "#db/write.ts";
import type { Result } from "#shared/result.ts";

/** Forecast and attendee stock reads share this batch. */
export const stockCatalogLinkReads = () =>
  [
    from(tables.stock_pool_listings).everyColumn(),
    from(tables.stock_item_listings).everyColumn(),
    allKitLinksQuery(),
    from(tables.stock_pools).sortedBy("id").pick("id", "name"),
  ] as const;

export const itemsAtLocations = () =>
  from(tables.stock_items, { location: {} });

export const stockItemsWithLocationsQuery = (poolId?: number) =>
  itemsAtLocations()
    .where((item) => equalIf(item.poolId, poolId))
    .sortedBy("id")
    .select((item) => ({
      ...pick(item, [
        "id",
        "name",
        "poolId",
        "quantity",
        "sku",
        "status",
        "trackingMode",
      ]),
      locationPath: item.location.path,
    }));

/** Transactional parent-to-listing link write function (attach or update). */
export type ListingLinkWrite<Row, Failure extends string> = (
  parentId: number,
  listingId: number,
  quantityRequired: number,
) => Promise<Result<Row, Failure>>;

const bindListingTable = <
  Name extends "stock_item_listings" | "stock_pool_listings",
  Key extends ColumnName<Name> & ("stockItemId" | "poolId"),
  Link extends Record<Key, Expr<number>> & {
    readonly listingId: Expr<number>;
    readonly quantityRequired: Expr<number>;
  },
  Stored extends { readonly itemName: string; readonly targetName: string },
>(
  {
    links,
    parentKey,
    probe,
    table,
  }: {
    readonly links: Query<Link>;
    readonly parentKey: Key;
    readonly probe: (parentId: number, listingId: number) => SqlStatement;
    readonly table: TableHandle<Name>;
  },
  select: LinkPairSelect<Name, Stored>,
  buildRow: (
    parentId: number,
    listingId: number,
    quantityRequired: number,
  ) => DecodedRowOf<Name> & NewValues<Name>,
) => {
  const ops = pairLinkOps(table, "listing", select);
  const named = links.join("listing", tables.listings, (link) =>
    equal(link.listingId, link.listing.id),
  );
  const linkedParentIds = (listingId: number) =>
    links
      .where((link) => equal(link.listingId, listingId))
      .values((link) => link[parentKey]);
  const forParent = <Row extends Link, First>(
    query: Query<Row, First>,
    parentId?: number,
  ) =>
    query
      .where((link) => equalIf(link[parentKey], parentId))
      .orderBy((link) => [link.listingId]);
  const parentColumn = (link: Link) =>
    ({ [parentKey]: link[parentKey] }) as Record<Key, Expr<number>>;
  const withNames = (parentId?: number) =>
    forParent(named, parentId).select((link) => ({
      ...parentColumn(link),
      listingId: link.listingId,
      listingName: link.listing.name,
      quantityRequired: link.quantityRequired,
    }));

  return <
    ParentTableName extends TableWithId,
    Parent extends { readonly name: string },
    Failure extends string,
  >(spec: {
    readonly checkAttach: (
      parent: Parent,
      alreadyAttached: boolean,
      quantityRequired: number,
    ) => Failure | null;
    readonly checkUpdate?: (
      stored: Stored,
      quantityRequired: number,
    ) => Failure | null;
    readonly parentQuery: (parentId: number) => RowsStatement<Parent>;
    readonly parentTable: TableHandle<ParentTableName>;
  }) => {
    type Row = DecodedRowOf<Name>;
    type CommandFailure = Failure | "listing_missing" | "notFound";

    const writeCommand =
      (
        verb: "attached" | "updated",
        plan: (
          tx: TxScope,
          parentId: number,
          listingId: number,
          quantityRequired: number,
        ) => Promise<
          { readonly refusal: CommandFailure } | PlannedLinkWrite<Row>
        >,
      ): ListingLinkWrite<Row, CommandFailure> =>
      (parentId, listingId, quantityRequired) =>
        commitLinkWrite({
          activityName: LINK_ACTIVITY_NAMES[table.name],
          kind: "listing",
          run: (tx) => plan(tx, parentId, listingId, quantityRequired),
          verb,
        });

    const getLinks = (parentId: number) =>
      readParentLinksOnPrimary(
        recordsOf(spec.parentTable).byId(parentId).probe(),
        forParent(links, parentId).everyColumn(),
      );

    const attach = writeCommand(
      "attached",
      async (tx, parentId, listingId, quantityRequired) => {
        const [parents, listings, existing] = await readBatchOn(tx, [
          spec.parentQuery(parentId),
          from(tables.listings).where({ id: listingId }).pick("id", "name"),
          probe(parentId, listingId),
        ]);
        const pair = requireAttachPair(parents, listings, "listing_missing");
        if ("refusal" in pair) return pair;
        const refusal = spec.checkAttach(
          pair.item,
          existing.length > 0,
          quantityRequired,
        );
        if (refusal !== null) return { refusal };
        const row = buildRow(parentId, listingId, quantityRequired);
        return {
          itemName: pair.item.name,
          row,
          targetName: pair.target.name,
          write: insertInto(table, row),
        };
      },
    );

    const update = writeCommand(
      "updated",
      async (tx, parentId, listingId, quantityRequired) => {
        const stored = await ops.read(tx, parentId, listingId);
        if (stored === undefined) return { refusal: "notFound" };
        const refusal = spec.checkUpdate?.(stored, quantityRequired) ?? null;
        if (refusal !== null) return { refusal };
        return {
          itemName: stored.itemName,
          row: buildRow(parentId, listingId, quantityRequired),
          targetName: stored.targetName,
          write: ops.update(parentId, listingId, { quantityRequired }),
        };
      },
    );

    return { attach, getLinks, linkedParentIds, ops, update, withNames };
  };
};

const listingPair = <
  Link extends { readonly listing: { readonly name: Expr<string> } },
  Parent extends Selection,
>(
  query: Query<Link>,
  parent: (link: Link) => Parent,
) =>
  query.select((link) => ({
    ...parent(link),
    targetName: link.listing.name,
  }));

export const listingLinkResource = {
  stock_item_listings: bindListingTable(
    linkTableOps.stock_item_listings,
    (query) =>
      listingPair(query, ({ stockItem }) => ({
        itemName: stockItem.name,
        itemTrackingMode: stockItem.trackingMode,
      })),
    (stockItemId, listingId, quantityRequired) => ({
      listingId,
      quantityRequired,
      stockItemId,
    }),
  ),
  stock_pool_listings: bindListingTable(
    linkTableOps.stock_pool_listings,
    (query) => listingPair(query, ({ pool }) => ({ itemName: pool.name })),
    (poolId, listingId, quantityRequired) => ({
      listingId,
      poolId,
      quantityRequired,
    }),
  ),
};
