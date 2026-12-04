// effects: pure
/**
 * Expand order bookings across per-(child, parent) allocations, preserving
 * exact `pricePaid` conservation across split rows.
 */

import type { ChildAllocation, ListingBooking } from "#db/attendee-types.ts";

/** Split a booking's `pricePaid` across its output rows in quantity proportion,
 * with the last row absorbing the rounding residue so the total is conserved. */
const splitPricePaid = (
  total: number | undefined,
  quantities: readonly number[],
  bookingQty: number,
): (number | undefined)[] => {
  if (total === undefined) return quantities.map(() => undefined);
  return quantities.reduce<{
    assigned: number;
    prices: (number | undefined)[];
  }>(
    ({ assigned, prices }, qty, i) => {
      const share =
        i === quantities.length - 1
          ? total - assigned
          : Math.round((total * qty) / bookingQty);
      return { assigned: assigned + share, prices: [...prices, share] };
    },
    { assigned: 0, prices: [] },
  ).prices;
};

/** Expand one booking into one row per `(child, parent)` allocation plus a
 * parent-less remainder row for any unallocated units. */
const expandBooking = <T extends ListingBooking>(
  booking: T,
  childAllocs: readonly { parentId: number; qty: number }[] | undefined,
  orderToken: string,
): T[] => {
  if (!childAllocs) return [{ ...booking, orderToken }] as T[];
  const allocatedQty = childAllocs.reduce((sum, a) => sum + a.qty, 0);
  const totalQty =
    booking.quantity === undefined ? allocatedQty : booking.quantity;
  const remainderQty = totalQty - allocatedQty;
  const rows: { parentId?: number; qty: number }[] = [
    ...childAllocs.map((a) => ({ parentId: a.parentId, qty: a.qty })),
    ...(remainderQty > 0 ? [{ qty: remainderQty }] : []),
  ];
  const prices = splitPricePaid(
    booking.pricePaid,
    rows.map((r) => r.qty),
    totalQty,
  );
  return rows.map((row, i) => ({
    ...booking,
    orderToken,
    quantity: row.qty,
    ...(row.parentId !== undefined ? { parentListingId: row.parentId } : {}),
    ...(prices[i] !== undefined ? { pricePaid: prices[i] } : {}),
  })) as T[];
};

/** Expand bookings by per-(child, parent) allocations with exact price split. */
export const expandChildAllocations = <T extends ListingBooking>(
  bookings: T[],
  allocations: ChildAllocation[],
): T[] => {
  const orderToken = crypto.randomUUID();
  const allocByChild = Map.groupBy(allocations, ({ childId }) => childId);
  return bookings.flatMap((booking) =>
    expandBooking(booking, allocByChild.get(booking.listingId), orderToken),
  );
};
