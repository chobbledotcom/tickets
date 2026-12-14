/**
 * Shared parent-to-listing link resource builder (`stock_item_listings` and
 * `stock_pool_listings`) and stock-item-with-location projection.
 */

import { pick } from "@std/collections";
import type { TxScope } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import {
  type Expr,
  equalIf,
  type ValuesStatement,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Query } from "#db/select/shape.ts";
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
  type PlannedLinkWrite,
  pairLinkOps,
  readParentLinksOnPrimary,
  requireAttachPair,
} from "#db/stock/link-writes.ts";
import { insertInto, update } from "#db/write.ts";
import type { Result } from "#shared/result.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";

/** Batch queries for pool-listing links, item-listing links, kit links, and
 *  pool names shared by forecast and attendee Stock tab reads. */
export const stockCatalogLinkReads = (): readonly [
  RowsStatement<DecodedRowOf<"stock_pool_listings">>,
  RowsStatement<DecodedRowOf<"stock_item_listings">>,
  ReturnType<typeof allKitLinksQuery>,
  RowsStatement<{ readonly id: number; readonly name: string }>,
] => [
  from(tables.stock_pool_listings).everyColumn(),
  from(tables.stock_item_listings).everyColumn(),
  allKitLinksQuery(),
  from(tables.stock_pools).sortedBy("id").pick("id", "name"),
];

const filterOptional = <Row, First>(
  query: Query<Row, First>,
  col: (row: Row) => Expr<number | null>,
  value: number | undefined,
) => query.where((row) => equalIf(col(row), value));

/** Read stock items joined with their location path, optionally scoped to one pool. */
export const stockItemsWithLocationsQuery = (
  poolId?: number,
): RowsStatement<
  StockItemCoreFields & {
    readonly locationPath: string;
    readonly poolId: number | null;
  }
> =>
  filterOptional(
    from(tables.stock_items, { location: {} }),
    (item) => item.poolId,
    poolId,
  )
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

type ListingLinkTableName = "stock_item_listings" | "stock_pool_listings";
type ListingRowByName = {
  readonly stock_item_listings: DecodedRowOf<"stock_item_listings">;
  readonly stock_pool_listings: DecodedRowOf<"stock_pool_listings">;
};
type ListingNamedRowByName = {
  readonly stock_item_listings: DecodedRowOf<"stock_item_listings"> & {
    readonly listingName: string;
  };
  readonly stock_pool_listings: DecodedRowOf<"stock_pool_listings"> & {
    readonly listingName: string;
  };
};

const namedListingLinks = <
  Row extends {
    readonly listing: { readonly name: Expr<string> };
    readonly listingId: Expr<number>;
    readonly quantityRequired: Expr<number>;
  },
  ParentKey extends string,
>(
  query: Query<Row, Row>,
  parentKey: ParentKey,
  parentExpr: (link: Row) => Record<ParentKey, Expr<number>>,
  parentId?: number,
) =>
  filterOptional(query, (link) => parentExpr(link)[parentKey], parentId)
    .orderBy((link) => [link.listingId])
    .select((link) => ({
      ...parentExpr(link),
      listingId: link.listingId,
      listingName: link.listing.name,
      quantityRequired: link.quantityRequired,
    }));

const listingTableAdapter = <Name extends ListingLinkTableName>(name: Name) => {
  type Row = ListingRowByName[Name];
  type NamedRow = ListingNamedRowByName[Name];
  const isItem = name === "stock_item_listings";
  return {
    buildRow: (
      parentId: number,
      listingId: number,
      quantityRequired: number,
    ): Row =>
      (isItem
        ? { listingId, quantityRequired, stockItemId: parentId }
        : { listingId, poolId: parentId, quantityRequired }) as Row,
    insert: (row: Row): SqlStatement =>
      isItem
        ? insertInto(
            tables.stock_item_listings,
            row as DecodedRowOf<"stock_item_listings">,
          )
        : insertInto(
            tables.stock_pool_listings,
            row as DecodedRowOf<"stock_pool_listings">,
          ),
    linkedParentIds: (listingId: number): ValuesStatement<number> =>
      isItem
        ? from(tables.stock_item_listings)
            .where({ listingId })
            .values((link) => link.stockItemId)
        : from(tables.stock_pool_listings)
            .where({ listingId })
            .values((link) => link.poolId),
    links: (parentId: number): RowsStatement<Row> =>
      (isItem
        ? from(tables.stock_item_listings)
            .where({ stockItemId: parentId })
            .sortedBy("listingId")
            .everyColumn()
        : from(tables.stock_pool_listings)
            .where({ poolId: parentId })
            .sortedBy("listingId")
            .everyColumn()) as RowsStatement<Row>,
    pairProbe: (parentId: number, listingId: number): SqlStatement =>
      isItem
        ? from(tables.stock_item_listings)
            .where({ listingId, stockItemId: parentId })
            .probe()
        : from(tables.stock_pool_listings)
            .where({ listingId, poolId: parentId })
            .probe(),
    setQty: (
      parentId: number,
      listingId: number,
      quantityRequired: number,
    ): SqlStatement =>
      isItem
        ? update(tables.stock_item_listings, { quantityRequired }).where({
            listingId,
            stockItemId: parentId,
          })
        : update(tables.stock_pool_listings, { quantityRequired }).where({
            listingId,
            poolId: parentId,
          }),
    withNames: (parentId?: number): RowsStatement<NamedRow> =>
      (isItem
        ? namedListingLinks(
            from(tables.stock_item_listings, { listing: {} }),
            "stockItemId",
            (link) => ({ stockItemId: link.stockItemId }),
            parentId,
          )
        : namedListingLinks(
            from(tables.stock_pool_listings, { listing: {} }),
            "poolId",
            (link) => ({ poolId: link.poolId }),
            parentId,
          )) as RowsStatement<NamedRow>,
  };
};

type ListingStoredByName = {
  readonly stock_item_listings: {
    readonly itemName: string;
    readonly itemTrackingMode: DecodedRowOf<"stock_items">["trackingMode"];
    readonly targetName: string;
  };
  readonly stock_pool_listings: {
    readonly itemName: string;
    readonly targetName: string;
  };
};

/** Transactional parent-to-listing link write function (attach or update). */
export type ListingLinkWrite<Row, Failure extends string> = (
  parentId: number,
  listingId: number,
  quantityRequired: number,
) => Promise<Result<Row, Failure>>;

const selectListingPair = <Name extends ListingLinkTableName>(): LinkPairSelect<
  Name,
  ListingStoredByName[Name]
> =>
  ((
    scoped: Parameters<
      LinkPairSelect<
        ListingLinkTableName,
        ListingStoredByName[ListingLinkTableName]
      >
    >[0],
  ) =>
    scoped.select((link) => ({
      ...("stockItem" in link
        ? {
            itemName: link.stockItem.name,
            itemTrackingMode: link.stockItem.trackingMode,
          }
        : { itemName: link.pool.name }),
      targetName: link.listing.name,
    }))) as LinkPairSelect<Name, ListingStoredByName[Name]>;

/** Build the complete transactional read/attach/update/detach surface for a
 *  parent-to-listing link table (`stock_item_listings` or `stock_pool_listings`). */
export const listingLinkResource = <
  Name extends ListingLinkTableName,
  ParentTableName extends TableWithId,
  Parent extends { readonly name: string },
  Failure extends string,
>(
  linksTable: TableHandle<Name>,
  spec: {
    readonly checkAttach: (
      parent: Parent,
      alreadyAttached: boolean,
      quantityRequired: number,
    ) => Failure | null;
    readonly checkUpdate?:
      | ((
          stored: ListingStoredByName[Name],
          quantityRequired: number,
        ) => Failure | null)
      | undefined;
    readonly parentQuery: (parentId: number) => RowsStatement<Parent>;
    readonly parentTable: TableHandle<ParentTableName>;
  },
): {
  readonly attach: ListingLinkWrite<
    ListingRowByName[Name],
    Failure | "listing_missing" | "notFound"
  >;
  readonly getLinks: (
    parentId: number,
  ) => Promise<ListingRowByName[Name][] | null>;
  readonly linkedParentIds: (listingId: number) => ValuesStatement<number>;
  readonly ops: ReturnType<typeof pairLinkOps<Name, ListingStoredByName[Name]>>;
  readonly update: ListingLinkWrite<
    ListingRowByName[Name],
    Failure | "listing_missing" | "notFound"
  >;
  readonly withNames: (
    parentId?: number,
  ) => RowsStatement<ListingNamedRowByName[Name]>;
} => {
  type Row = ListingRowByName[Name];
  type CommandFailure = Failure | "listing_missing" | "notFound";
  const ops = pairLinkOps(linksTable, "listing", selectListingPair<Name>());
  const activityName = LINK_ACTIVITY_NAMES[linksTable.name];
  const adapter = listingTableAdapter(linksTable.name);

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
    ) =>
    (
      parentId: number,
      listingId: number,
      quantityRequired: number,
    ): Promise<Result<Row, CommandFailure>> =>
      commitLinkWrite<Row, CommandFailure>({
        activityName,
        kind: "listing",
        run: (tx) => plan(tx, parentId, listingId, quantityRequired),
        verb,
      });

  const getLinks = (parentId: number): Promise<Row[] | null> =>
    readParentLinksOnPrimary(
      recordsOf(spec.parentTable).byId(parentId).probe(),
      adapter.links(parentId),
    );

  const attach = writeCommand(
    "attached",
    async (tx, parentId, listingId, quantityRequired) => {
      const [parents, listings, existing] = await readBatchOn(tx, [
        spec.parentQuery(parentId),
        from(tables.listings).where({ id: listingId }).pick("id", "name"),
        adapter.pairProbe(parentId, listingId),
      ]);
      const pair = requireAttachPair(parents, listings, "listing_missing");
      if ("refusal" in pair) return pair;
      const refusal = spec.checkAttach(
        pair.item,
        existing.length > 0,
        quantityRequired,
      );
      if (refusal !== null) return { refusal };
      const row = adapter.buildRow(parentId, listingId, quantityRequired);
      return {
        itemName: pair.item.name,
        row,
        targetName: pair.target.name,
        write: adapter.insert(row),
      };
    },
  );

  const updateLink = writeCommand(
    "updated",
    async (tx, parentId, listingId, quantityRequired) => {
      const stored = await ops.read(tx, parentId, listingId);
      if (stored === undefined) return { refusal: "notFound" };
      const refusal = spec.checkUpdate?.(stored, quantityRequired) ?? null;
      if (refusal !== null) return { refusal };
      return {
        itemName: stored.itemName,
        row: adapter.buildRow(parentId, listingId, quantityRequired),
        targetName: stored.targetName,
        write: adapter.setQty(parentId, listingId, quantityRequired),
      };
    },
  );

  return {
    attach,
    getLinks,
    linkedParentIds: adapter.linkedParentIds,
    ops,
    update: updateLink,
    withNames: adapter.withNames,
  };
};
