/** Primary-read loaders for the manual-hold transfer confirmation screen. */

import { pick } from "@std/collections/pick";
import { readBatchPrimary } from "#db/read.ts";
import { desc, equal, greaterThan } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { NodeOf } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  bookingLineBaseSelect,
  customerBookingRows,
  itemActiveAllocationRowsQuery,
} from "#db/stock/allocation-guards.ts";
import { decryptAttendeeRows } from "#db/stock/allocation-reads.ts";
import { itemsAtLocations } from "#db/stock/listing-links.ts";
import {
  type BookingAttendeeIdentity,
  type BookingWindow,
  bookingWindowOf,
  hasManualHold,
  type StockBookingDates,
} from "#shared/stock/allocations.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";

/** Item facts shown on the manual-hold transfer review screen. */
export type TransferHoldItemView = Omit<StockItemCoreFields, "status"> & {
  readonly hasRequiredKit: boolean;
  readonly locationPath: string;
  readonly manualHold: boolean;
  readonly revision: number;
};

/** Reviewed order-line facts shown beside the item on transfer confirmation. */
export type TransferHoldBookingView = BookingAttendeeIdentity &
  StockBookingDates & {
    readonly orderQuantity: number;
    readonly window: BookingWindow;
  };

/* jscpd:ignore-start -- static column list */
const TRANSFER_ITEM_COLUMNS = [
  "id",
  "name",
  "quantity",
  "revision",
  "sku",
  "status",
  "trackingMode",
] as const;
/* jscpd:ignore-end */

const transferItemReads = (itemId: number) =>
  [
    itemsAtLocations()
      .where({ id: itemId })
      .select((item) => ({
        ...pick(item, TRANSFER_ITEM_COLUMNS),
        locationPath: item.location.path,
      })),
    itemActiveAllocationRowsQuery(itemId).probe(),
    from(tables.stock_item_accessories)
      .where({ parentItemId: itemId, requiredInKit: 1 })
      .probe(),
  ] as const;

const bookingLineSelect = (
  line: NodeOf<ReturnType<typeof customerBookingRows>>,
) => ({
  ...bookingLineBaseSelect(line),
  attendeeId: line.attendeeId,
  piiBlob: line.attendee.piiBlob,
});

/** Load the stock item and either one named order line or recent order choices
 *  for the manual-hold transfer screen. Returns `null` when the item is missing. */
export const loadTransferHoldView = async (
  itemId: number,
  target: {
    readonly attendeeId: number;
    readonly listingAttendeeId: number;
  } | null,
  getPrivateKey: () => Promise<CryptoKey>,
): Promise<
  | {
      readonly booking: TransferHoldBookingView | null;
      readonly item: TransferHoldItemView;
      readonly kind: "confirm";
    }
  | {
      readonly bookings: readonly TransferHoldBookingView[];
      readonly item: TransferHoldItemView;
      readonly kind: "pick";
    }
  | null
> => {
  const bookingQuery =
    target !== null
      ? customerBookingRows()
          .where((line) => [
            equal(line.id, target.listingAttendeeId),
            equal(line.attendeeId, target.attendeeId),
            greaterThan(line.quantity, 0),
          ])
          .select(bookingLineSelect)
      : customerBookingRows()
          .where((line) => greaterThan(line.quantity, 0))
          .orderBy((line) => [desc(line.id)])
          .limit(50)
          .select(bookingLineSelect);
  const [items, activeProbe, kitProbe, bookings] = await readBatchPrimary([
    ...transferItemReads(itemId),
    bookingQuery,
  ]);
  const stored = items[0];
  if (stored === undefined) return null;
  const { status, ...itemFields } = stored;
  const item: TransferHoldItemView = {
    ...itemFields,
    hasRequiredKit: kitProbe.length > 0,
    manualHold: hasManualHold({ status }, activeProbe.length > 0),
  };
  const timezone = settingsRead.timezone;
  const decrypted = await decryptAttendeeRows(bookings, getPrivateKey);
  const hydrated: TransferHoldBookingView[] = decrypted.map(
    ({ id, quantity, ...row }) => ({
      ...row,
      listingAttendeeId: id,
      orderQuantity: quantity,
      window: bookingWindowOf(row, timezone),
    }),
  );
  return target !== null
    ? { booking: hydrated[0] ?? null, item, kind: "confirm" }
    : { bookings: hydrated, item, kind: "pick" };
};
