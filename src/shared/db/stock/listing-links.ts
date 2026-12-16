/** Stock item and pool links to listings. */

import { pick } from "@std/collections/pick";
import type { TxScope } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import {
  among,
  type Condition,
  type Expr,
  equal,
  equalIf,
  inStatement,
  type ValuesStatement,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node, Query, Selection } from "#db/select/shape.ts";
import {
  type DecodedRowOf,
  type TableHandle,
  type TableWithId,
  tables,
} from "#db/select/tables.ts";
import type { RowsStatement, SqlStatement } from "#db/sql.ts";
import { checkCatalogImpactOn } from "#db/stock/forecast/catalog-impact.ts";
import {
  idNameChoicesQuery,
  STOCK_SUPPLY_COLUMNS,
} from "#db/stock/forecast/catalog-reads.ts";
import {
  commitLinkWrite,
  LINK_ACTIVITY_NAMES,
  type LinkPairSelect,
  linkTableOps,
  type PairLinkOps,
  type PlannedLinkWrite,
  pairLinkOps,
  readParentLinksOnPrimary,
  requireAttachPair,
  type StockMemberSummary,
} from "#db/stock/link-writes.ts";
import { type ColumnName, insertInto, type NewValues } from "#db/write.ts";
import type { Result } from "#shared/result.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import type {
  CatalogEditChange,
  CatalogImpactRefusal,
} from "#shared/stock/forecast/catalog-impact.ts";

/** The id and the name of each listing, for a list of choices. */
export const listingChoicesQuery = idNameChoicesQuery(from(tables.listings));

/** Query `{ id, name }` for stock pools matching a predicate, sorted by id. */
export const stockPoolsWhere = (
  predicate: (pool: Node<"stock_pools">) => Condition,
) =>
  from(tables.stock_pools).where(predicate).sortedBy("id").pick("id", "name");

/** Query stock items whose id appears in a SQL id set statement. */
export const stockItemsInQuery = (ids: SqlStatement) =>
  from(tables.stock_items).where((item) => inStatement(item.id, ids));

export const itemsAtLocations = () =>
  from(tables.stock_items, { location: {} });

export type StockAtLocation = StockItemCoreFields &
  Pick<StockMemberSummary, "locationPath"> & {
    readonly poolId: number | null;
  };

export const selectItemAtLocation = (
  item: Node<"stock_items", { location: Record<never, never> }>,
) => ({
  ...pick(item, STOCK_SUPPLY_COLUMNS),
  locationPath: item.location.path,
});

export const stockItemsWithLocationsQuery = (
  poolId: number,
): RowsStatement<StockAtLocation> =>
  itemsAtLocations()
    .where({ poolId })
    .sortedBy("id")
    .select(selectItemAtLocation);

/** Transactional parent-to-listing link write function (attach or update). */
export type ListingLinkWrite<Row, Failure> = (
  parentId: number,
  listingId: number,
  quantityRequired: number,
  confirmImpact?: string | undefined,
) => Promise<Result<Row, Failure>>;

type ListingLinkTableName = "stock_item_listings" | "stock_pool_listings";

type ListingLinkResource<
  Name extends ListingLinkTableName,
  Stored,
  Failure extends string,
> = {
  readonly attach: ListingLinkWrite<
    DecodedRowOf<Name>,
    Failure | "listing_missing" | "notFound" | CatalogImpactRefusal
  >;
  readonly getLinks: (parentId: number) => Promise<DecodedRowOf<Name>[] | null>;
  readonly linkedParentIds: (
    listingIds: number | readonly number[],
  ) => ValuesStatement<number>;
  readonly ops: PairLinkOps<Name, Stored>;
  readonly update: ListingLinkWrite<
    DecodedRowOf<Name>,
    Failure | "listing_missing" | "notFound" | CatalogImpactRefusal
  >;
  readonly withNames: (
    parentId?: number,
  ) => RowsStatement<DecodedRowOf<Name> & { readonly listingName: string }>;
};

type ListingLinkSpec<
  ParentTableName extends TableWithId,
  Parent extends { readonly name: string },
  Stored,
  Failure extends string,
> = {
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
};

type ListingLinkBinder<
  Name extends ListingLinkTableName,
  ParentTableName extends TableWithId,
  Parent extends { readonly name: string },
  Stored,
> = <Failure extends string>(
  spec: ListingLinkSpec<ParentTableName, Parent, Stored, Failure>,
) => ListingLinkResource<Name, Stored, Failure>;

const bindListingTable = <
  Name extends ListingLinkTableName,
  Key extends ColumnName<Name> & ("stockItemId" | "poolId"),
  Link extends Record<Key, Expr<number>> & {
    readonly listingId: Expr<number>;
    readonly quantityRequired: Expr<number>;
  },
  ParentSelection extends Record<Key, Expr<number>>,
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
  selectParent: (link: Link) => ParentSelection,
  buildRow: (
    parentId: number,
    listingId: number,
    quantityRequired: number,
  ) => DecodedRowOf<Name> & NewValues<Name>,
  impactChanges: {
    readonly detach: (parentId: number, listingId: number) => CatalogEditChange;
    readonly save: (
      parentId: number,
      listingId: number,
      quantityRequired: number,
    ) => CatalogEditChange;
  },
) => {
  const ops = pairLinkOps(
    table,
    "listing",
    select,
    (tx, parentId, listingId, _stored, confirmImpact) =>
      checkCatalogImpactOn(
        tx,
        impactChanges.detach(parentId, listingId),
        confirmImpact,
      ),
  );
  const named = links.join("listing", tables.listings, (link) =>
    equal(link.listingId, link.listing.id),
  );
  const linkedParentIds = (
    listingIds: number | readonly number[],
  ): ValuesStatement<number> =>
    links
      .where((link) =>
        typeof listingIds === "number"
          ? equal(link.listingId, listingIds)
          : among(link.listingId, listingIds),
      )
      .values((link) => link[parentKey]);
  const forParent = <Row extends Link, First>(
    query: Query<Row, First>,
    parentId?: number,
  ) =>
    query
      .where((link) => equalIf(link[parentKey], parentId))
      .orderBy((link) => [link.listingId]);
  const withNames = (parentId?: number) =>
    forParent(named, parentId).select((link) => ({
      ...selectParent(link),
      listingId: link.listingId,
      listingName: link.listing.name,
      quantityRequired: link.quantityRequired,
    }));

  return <
    ParentTableName extends TableWithId,
    Parent extends { readonly name: string },
    Failure extends string,
  >(
    spec: ListingLinkSpec<ParentTableName, Parent, Stored, Failure>,
  ) => {
    type Row = DecodedRowOf<Name>;
    type CommandFailure =
      | Failure
      | "listing_missing"
      | "notFound"
      | CatalogImpactRefusal;

    const writeCommand =
      (
        verb: "attached" | "updated",
        plan: (
          tx: TxScope,
          target: {
            readonly listingId: number;
            readonly parentId: number;
            readonly quantityRequired: number;
          },
        ) => Promise<
          { readonly refusal: CommandFailure } | PlannedLinkWrite<Row>
        >,
      ): ListingLinkWrite<Row, CommandFailure> =>
      (parentId, listingId, quantityRequired, confirmImpact) =>
        commitLinkWrite({
          activityName: LINK_ACTIVITY_NAMES[table.name],
          kind: "listing",
          run: async (tx) => {
            const planned = await plan(tx, {
              listingId,
              parentId,
              quantityRequired,
            });
            if ("refusal" in planned) return planned;
            const impact = await checkCatalogImpactOn(
              tx,
              impactChanges.save(parentId, listingId, quantityRequired),
              confirmImpact,
            );
            return impact !== null ? { refusal: impact } : planned;
          },
          verb,
        });

    const getLinks = (parentId: number) =>
      readParentLinksOnPrimary(
        recordsOf(spec.parentTable).byId(parentId).probe(),
        forParent(links, parentId).everyColumn(),
      );

    const attach = writeCommand(
      "attached",
      async (tx, { listingId, parentId, quantityRequired }) => {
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
      async (tx, { listingId, parentId, quantityRequired }) => {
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
  First,
  Parent extends Selection,
>(
  query: Query<Link, First>,
  parent: (link: Link) => Parent,
) =>
  query.select((link) => ({
    ...parent(link),
    targetName: link.listing.name,
  }));

const listingImpactChanges = <Key extends "poolId" | "stockItemId">(
  parentKey: Key,
  detachKind: "item_listing_detach" | "pool_listing_detach",
  saveKind: "item_listing_save" | "pool_listing_save",
) => ({
  detach: (parentId: number, listingId: number) =>
    ({
      [parentKey]: parentId,
      kind: detachKind,
      listingId,
    }) as CatalogEditChange,
  save: (parentId: number, listingId: number, quantityRequired: number) =>
    ({
      [parentKey]: parentId,
      kind: saveKind,
      listingId,
      quantityRequired,
    }) as CatalogEditChange,
});

export const listingLinkResource: {
  readonly stock_item_listings: ListingLinkBinder<
    "stock_item_listings",
    "stock_items",
    Pick<
      DecodedRowOf<"stock_items">,
      "id" | "name" | "status" | "trackingMode"
    >,
    {
      readonly itemName: string;
      readonly itemTrackingMode: DecodedRowOf<"stock_items">["trackingMode"];
      readonly targetName: string;
    }
  >;
  readonly stock_pool_listings: ListingLinkBinder<
    "stock_pool_listings",
    "stock_pools",
    Pick<DecodedRowOf<"stock_pools">, "id" | "name">,
    { readonly itemName: string; readonly targetName: string }
  >;
} = {
  stock_item_listings: bindListingTable(
    linkTableOps.stock_item_listings,
    (query) =>
      listingPair(query, ({ stockItem }) => ({
        itemName: stockItem.name,
        itemTrackingMode: stockItem.trackingMode,
      })),
    (link) => ({ stockItemId: link.stockItemId }),
    (stockItemId, listingId, quantityRequired) => ({
      listingId,
      quantityRequired,
      stockItemId,
    }),
    listingImpactChanges(
      "stockItemId",
      "item_listing_detach",
      "item_listing_save",
    ),
  ),
  stock_pool_listings: bindListingTable(
    linkTableOps.stock_pool_listings,
    (query) => listingPair(query, ({ pool }) => ({ itemName: pool.name })),
    (link) => ({ poolId: link.poolId }),
    (poolId, listingId, quantityRequired) => ({
      listingId,
      poolId,
      quantityRequired,
    }),
    listingImpactChanges("poolId", "pool_listing_detach", "pool_listing_save"),
  ),
};
