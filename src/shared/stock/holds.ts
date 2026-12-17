// effects: pure
/** A hold consumes capacity, not custody or order credit. */
import * as v from "valibot";
import { addDays } from "#shared/dates.ts";
import type {
  ActiveAllocationInterval,
  BookingWindow,
} from "#shared/stock/allocations/rules.ts";
import type { StockItemStatus } from "#shared/stock/machines.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export const StockHoldOutcomeSchema = v.picklist([
  "open",
  "released",
  "transferred",
]);

export type HoldInterval = {
  readonly stockItemId: number;
  readonly firstDay: DateString;
  readonly lastDay: DateString;
  readonly quantity: number;
};

export type StockHold = HoldInterval & {
  readonly id: number;
  readonly revision: number;
  readonly outcome: v.InferOutput<typeof StockHoldOutcomeSchema>;
  readonly heldFor: string;
  readonly allocationId: number | null;
};

/** Staff choose the last day to keep the stock, not the first free day. */
export const holdWindow = (hold: HoldInterval): NonNullable<BookingWindow> => ({
  endDay: addDays(hold.lastDay, 1),
  startDay: hold.firstDay,
});

export const holdIntervals = (holds: readonly HoldInterval[]): ItemClaim[] =>
  holds.map((hold) => ({
    manual: true,
    quantity: hold.quantity,
    status: "reserved",
    stockItemId: hold.stockItemId,
    window: holdWindow(hold),
  }));

export const holdState = (
  hold: Pick<StockHold, "outcome" | "lastDay">,
  today: DateString,
) =>
  hold.outcome === "open" && hold.lastDay < today ? "expired" : hold.outcome;

type ItemCustody = { readonly id: number; readonly status: StockItemStatus };
type OrderClaim = ActiveAllocationInterval & {
  readonly stockItemId: number;
  readonly listingAttendeeId?: number;
};

export type ItemClaim = OrderClaim & { readonly manual?: true };

/** A checkout without an order has no known return date. */
export const outsideOrderClaims = (
  items: readonly ItemCustody[],
  orders: readonly Pick<OrderClaim, "stockItemId" | "status">[],
  holds: readonly HoldInterval[] = [],
): readonly ItemClaim[] => {
  const checkedOut = new Set(
    orders.flatMap((row) =>
      row.status === "checked_out" ? [row.stockItemId] : [],
    ),
  );
  const direct = items.flatMap((item): ItemClaim[] =>
    item.status === "checked_out" && !checkedOut.has(item.id)
      ? [
          {
            quantity: 1,
            status: "checked_out",
            stockItemId: item.id,
            window: null,
          },
        ]
      : [],
  );
  return direct.concat(holdIntervals(holds));
};

export const claimsByItem = (
  items: readonly ItemCustody[],
  orders: readonly OrderClaim[],
  holds?: readonly HoldInterval[],
): ReadonlyMap<number, readonly ItemClaim[]> => {
  const extra = outsideOrderClaims(items, orders, holds);
  const claims = extra.length === 0 ? orders : extra.concat(orders);
  return Map.groupBy(claims, (claim) => claim.stockItemId);
};
