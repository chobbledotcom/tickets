/** Primary-read loaders for the manual-hold transfer confirmation screen. */

import { pick } from "@std/collections/pick";
import { customerBookingRows } from "#db/attendees/booking-lines.ts";
import { readBatchPrimary } from "#db/read.ts";
import { desc, equal, greaterThan } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { NodeOf } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { bookingLineBaseSelect } from "#db/stock/allocations/guards.ts";
import { decryptAttendeeRows } from "#db/stock/allocations/reads.ts";
import { HOLD_COLUMNS, liveHoldRows } from "#db/stock/hold-reads.ts";
import { itemsAtLocations } from "#db/stock/listing-links.ts";
import {
  type BookingAttendeeIdentity,
  bookingWindowOf,
  type ReviewedOrderFacts,
  type StockBookingDates,
} from "#shared/stock/allocations/rules.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import type { StockHold } from "#shared/stock/holds.ts";
import { todayDateInTz } from "#shared/timezone.ts";

/** Item facts shown on the manual-hold transfer review screen. */
export type TransferHoldItemView = Pick<
  StockItemCoreFields,
  "id" | "sku" | "name"
> & {
  readonly hasRequiredKit: boolean;
  readonly locationPath: string;
  readonly hold: StockHold;
  readonly revision: number;
};

/** Reviewed order-line facts shown beside the item on transfer confirmation. */
export type TransferHoldBookingView = BookingAttendeeIdentity &
  ReviewedOrderFacts &
  StockBookingDates;

/* jscpd:ignore-start -- static column list */
const TRANSFER_ITEM_COLUMNS = ["id", "name", "revision", "sku"] as const;
/* jscpd:ignore-end */

const transferItemReads = (itemId: number, holdId: number) =>
  [
    itemsAtLocations()
      .where({ id: itemId })
      .select((item) => ({
        ...pick(item, TRANSFER_ITEM_COLUMNS),
        locationPath: item.location.path,
      })),
    liveHoldRows(todayDateInTz(settingsRead.timezone), [itemId])
      .where({ id: holdId })
      .pick(...HOLD_COLUMNS),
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
  holdId: number,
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
  | { readonly kind: "unavailable" }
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
  const [items, [hold], kitProbe, bookings] = await readBatchPrimary([
    ...transferItemReads(itemId, holdId),
    bookingQuery,
  ]);
  const stored = items[0];
  if (stored === undefined) return null;
  if (hold === undefined) return { kind: "unavailable" };
  const item: TransferHoldItemView = {
    ...stored,
    hasRequiredKit: kitProbe.length > 0,
    hold,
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
