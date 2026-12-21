import type { TxScope } from "#db/client.ts";
import { readBatchOn, readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import type { Node, Query, Selection } from "#db/select/shape.ts";
import { type TableHandle, tables } from "#db/select/tables.ts";
import type { RowsStatement, SqlStatement } from "#db/sql.ts";
import { commitLinkWrite, requireAttachPair } from "#db/stock/link-writes.ts";
import type { LinkResult } from "#shared/stock/catalogue-impact.ts";

type Names = { readonly itemName: string; readonly targetName: string };
type LinkTable = "stock_item_listings" | "stock_pool_listings";
type LinkedListing =
  | Node<"stock_item_listings", { listing: object }>
  | Node<"stock_pool_listings", { listing: object }>;

/** The pair that identifies a link also supplies both IDs on insert. */
export const listingKeys = <
  Name extends LinkTable,
  Parent extends object & Parameters<ReturnType<typeof from<Name>>["where"]>[0],
>(
  table: TableHandle<Name>,
  parent: (id: number) => Parent,
) => {
  const pair = (id: number, listingId: number) => ({
    ...parent(id),
    listingId,
  });
  return {
    pair,
    parent,
    row: (id: number, listingId: number, quantityRequired: number) => ({
      ...pair(id, listingId),
      quantityRequired,
    }),
    scope: (id: number) => from(table).where(parent(id)),
  };
};

export const listingPair = (
  parent: Pick<Node<"stock_pools"> | Node<"stock_items">, "name">,
  link: LinkedListing,
) => ({
  itemName: parent.name,
  quantityRequired: link.quantityRequired,
  targetName: link.listing.name,
});

export const namedListings = <
  Link extends LinkedListing,
  First,
  Parent extends Selection,
>(
  links: Query<Link, First>,
  parent: (link: Link) => Parent,
) =>
  links
    .orderBy((link) => [link.listingId])
    .select((link) => ({
      ...parent(link),
      listingId: link.listingId,
      listingName: link.listing.name,
      quantityRequired: link.quantityRequired,
    }));

export type ListingWrite<Row, Failure> = (
  id: number,
  listingId: number,
  quantity: number,
  confirmImpact?: string,
) => Promise<LinkResult<Row, Failure>>;

/** A link and its activity entry use the names read under the write lock. */
export const listingLinkCommands = <
  Row,
  Parent extends { name: string },
  Stored extends Names & { quantityRequired: number },
  Failure extends string,
>(spec: {
  table: LinkTable;
  parent: (id: number) => RowsStatement<Parent>;
  exists: (id: number) => SqlStatement;
  scope: (id: number) => {
    sortedBy: (key: "listingId") => { everyColumn: () => RowsStatement<Row> };
    where: (pair: { listingId: number }) => { probe: () => SqlStatement };
  };
  row: (id: number, listingId: number, quantityRequired: number) => Row;
  insert: (row: Row) => SqlStatement;
  ops: {
    read: (
      tx: TxScope,
      id: number,
      listingId: number,
    ) => Promise<Stored | undefined>;
    update: (
      id: number,
      listingId: number,
      values: { quantityRequired: number },
    ) => SqlStatement;
  };
  checkAttach: (
    parent: Parent,
    duplicate: boolean,
    quantity: number,
  ) => Failure | null;
  checkUpdate?: (stored: Stored, quantity: number) => Failure | null;
}) => {
  type FailureReason = Failure | "listing_missing" | "notFound";
  type Write = ListingWrite<Row, FailureReason>;
  const commit = (
    verb: "attached" | "updated",
    parentId: number,
    childId: number,
    confirmImpact: string | undefined,
    run: Parameters<typeof commitLinkWrite<Row, FailureReason>>[0]["run"],
  ) =>
    commitLinkWrite<Row, FailureReason>({
      childId,
      confirmImpact,
      parentId,
      run,
      table: spec.table,
      verb,
    });

  const attach: Write = (id, listingId, quantity, confirmImpact) =>
    commit("attached", id, listingId, confirmImpact, async (tx) => {
      const [parents, listings, existing] = await readBatchOn(tx, [
        spec.parent(id),
        from(tables.listings).where({ id: listingId }).pick("id", "name"),
        spec.scope(id).where({ listingId }).probe(),
      ]);
      const pair = requireAttachPair(parents, listings, "listing_missing");
      if ("refusal" in pair) return pair;
      const refusal = spec.checkAttach(
        pair.item,
        existing.length > 0,
        quantity,
      );
      if (refusal) return { refusal };
      const row = spec.row(id, listingId, quantity);
      return {
        itemName: pair.item.name,
        previous: 0,
        quantityRequired: quantity,
        row,
        targetName: pair.target.name,
        write: spec.insert(row),
      };
    });

  const update: Write = (id, listingId, quantityRequired, confirmImpact) =>
    commit("updated", id, listingId, confirmImpact, async (tx) => {
      const stored = await spec.ops.read(tx, id, listingId);
      if (!stored) return { refusal: "notFound" };
      const refusal = spec.checkUpdate?.(stored, quantityRequired);
      if (refusal) return { refusal };
      return {
        ...stored,
        previous: stored.quantityRequired,
        quantityRequired,
        row: spec.row(id, listingId, quantityRequired),
        write: spec.ops.update(id, listingId, { quantityRequired }),
      };
    });

  const getLinks = async (id: number) => {
    const [parent, links] = await readBatchPrimary([
      spec.exists(id),
      spec.scope(id).sortedBy("listingId").everyColumn(),
    ]);
    return parent.length === 0 ? null : links;
  };
  return { attach, getLinks, update };
};
