/** Shared read-only catalog query builders for stock items, pools, and links. */

import { pick } from "@std/collections/pick";
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { refundedForBooking, refundedRowOf } from "#db/attendees/select.ts";
import { type Expr, equal, greaterThan } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node, Query } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import type { RowsStatement } from "#db/sql.ts";
import {
  bookingWindowOf,
  type StockBookingDates,
} from "#shared/stock/allocations/rules.ts";

/* jscpd:ignore-start -- static column lists */
export const DEMAND_COLUMNS = [
  "id",
  "poolId",
  "status",
  "trackingMode",
] as const;

export const STOCK_SUPPLY_COLUMNS = [
  ...DEMAND_COLUMNS,
  "name",
  "quantity",
  "sku",
] as const;
/* jscpd:ignore-end */

export const idNameChoicesQuery =
  <Row extends { readonly id: Expr<number>; readonly name: Expr<string> }>(
    base: Query<Row>,
  ) =>
  () =>
    base
      .orderBy((row) => [row.id])
      .select((row) => ({
        id: row.id,
        name: row.name,
      }));

/** Narrow pool id + name choices for pickers, forecast, and impact checks. */
export const stockPoolChoicesQuery = idNameChoicesQuery(
  from(tables.stock_pools),
);

/** Every stock item kit accessory link row. */
export const allKitLinksQuery = () =>
  from(tables.stock_item_accessories).everyColumn();

/** Catalog link and pool tables read together by forecast and impact checks. */
export const stockCatalogLinkReads = (): readonly [
  RowsStatement<DecodedRowOf<"stock_pool_listings">>,
  RowsStatement<DecodedRowOf<"stock_item_listings">>,
  RowsStatement<DecodedRowOf<"stock_item_accessories">>,
  RowsStatement<{ readonly id: number; readonly name: string }>,
] => [
  from(tables.stock_pool_listings).everyColumn(),
  from(tables.stock_item_listings).everyColumn(),
  allKitLinksQuery(),
  stockPoolChoicesQuery(),
];

/** Active customer booking lines with positive quantity (forecast + impact). */
export const customerStockLinesQuery = () =>
  from(tables.listing_attendees, { attendee: {} }).where((line) => [
    equal(line.attendee.kind, ATTENDEE_KIND),
    greaterThan(line.quantity, 0),
  ]);

/** Shared booking-line projection columns used by forecast and impact reads. */
export const customerStockLineSelect = (line: Node<"listing_attendees">) => ({
  ...pick(line, [
    "attendeeId",
    "endAt",
    "id",
    "listingId",
    "quantity",
    "startAt",
  ]),
  refunded: refundedForBooking(refundedRowOf(line)),
});

/** Shared booking-line projection columns with joined listing date. */
export const customerStockLineWithDateSelect = (
  line: Node<"listing_attendees"> & {
    readonly listing: { readonly date: Expr<string | null> };
  },
) => ({
  ...customerStockLineSelect(line),
  listingDate: line.listing.date,
});

/** Stock items sorted by id, picking supply columns plus optional extra keys. */
export const sortedStockSupplyItemsQuery = () =>
  from(tables.stock_items).sortedBy("id");

/** Project a DB booking row into the shared forecast/planner/impact shape. */
export const toStockBooking = (
  row: StockBookingDates & {
    readonly attendeeId: number;
    readonly id: number;
    readonly listingId: number;
    readonly listingName?: string | undefined;
    readonly quantity: number;
    readonly refunded: boolean | number;
  },
  timezone: string,
) => ({
  ...pick(row, ["attendeeId", "listingId", "quantity"]),
  attendeeName: "",
  listingAttendeeId: row.id,
  listingName: row.listingName ?? "",
  refunded: Boolean(row.refunded),
  window: bookingWindowOf(row, timezone),
});
