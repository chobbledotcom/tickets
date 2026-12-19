/** Read projection for `/admin/attendees/:attendeeId/stock`. */

import { pick } from "@std/collections/pick";
import { customerBookingRows } from "#db/attendees/booking-lines.ts";
import { refundedForBooking, refundedRowOf } from "#db/attendees/select.ts";
import { readRowsPrimary } from "#db/read.ts";
import { equal, greaterThan } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { bookingLineBaseSelect } from "#db/stock/allocations/guards.ts";
import {
  type OrderStockLine,
  readOrderStock,
} from "#db/stock/allocations/handover.ts";
import {
  pickerAvailability,
  pickerQuery,
  type StockPicker,
} from "#db/stock/allocations/picker.ts";
import {
  byId,
  compact,
  mapNotNullish,
  requiredMapValue,
  unique,
  uniqueBy,
} from "#fp";
import { sortedByString } from "#fp-strings";
import { adminPath } from "#shared/admin-surface.ts";
import { addDays } from "#shared/dates.ts";
import {
  type BookingWindow,
  bookingWindowOf,
  type StockBookingDates,
  withBookingWindows,
} from "#shared/stock/allocations/rules.ts";
import {
  onHandQuantityOf,
  type StockItemCoreFields,
} from "#shared/stock/calculators.ts";
import { claimsByItem } from "#shared/stock/holds.ts";
import { isStockItemUsable } from "#shared/stock/machines.ts";
import { freeQuantityOnWindow } from "#shared/stock/plan/explain.ts";
import { todayDateInTz } from "#shared/timezone.ts";

export type BookingPickerCandidate = Omit<StockItemCoreFields, "quantity"> & {
  readonly freeQuantity: number;
  readonly hasRequiredKit: boolean;
  readonly locationPath: string;
  readonly onHand: number;
  readonly recommended: boolean;
};

export type ManualHoldCandidate = Pick<
  BookingPickerCandidate,
  "id" | "locationPath" | "name" | "sku"
> & {
  /** @unread-fields dynamic-read: stockItemIdentityColumns links the bin. */
  readonly locationId: number;
  /** @unread-fields dynamic-read: stockItemIdentityColumns shows the hold. */
  readonly quantity: number;
  readonly revision: number;
  readonly holdId: number;
  readonly heldFor: string;
  readonly lastDay: string;
};

export type AttendeeStockLineView = StockBookingDates &
  OrderStockLine & {
    readonly bookingRefunded: boolean;
    readonly candidates: readonly BookingPickerCandidate[];
    readonly endAgentName: string | null;
    readonly endDone: boolean;
    readonly endTime: string;
    readonly forecastHref: string | null;
    readonly listingAttendeeId: number;
    readonly listingName: string;
    readonly manualHolds: readonly ManualHoldCandidate[];
    readonly quantity: number;
    readonly startAgentName: string | null;
    readonly startDone: boolean;
    readonly startTime: string;
    readonly window: BookingWindow;
  };

const bookingWindowKey = (window: BookingWindow): string =>
  window === null ? "" : `${window.startDay}|${window.endDay}`;

/** A partial hold leaves the rest of the batch available. */
export const loadAttendeeStockTabData = async (
  attendeeId: number,
  filter: StockPicker,
): Promise<{
  lines: AttendeeStockLineView[];
  next: number | undefined;
  found: boolean;
}> => {
  const lines = await readRowsPrimary(
    customerBookingRows()
      .where((line) => [
        equal(line.attendeeId, attendeeId),
        greaterThan(line.quantity, 0),
      ])
      .sortedBy("startAt", "listingId")
      .select((line) => ({
        ...bookingLineBaseSelect(line),
        ...pick(line, [
          "endAgentId",
          "endDone",
          "endTime",
          "startAgentId",
          "startDone",
          "startTime",
        ]),
        refunded: refundedForBooking(refundedRowOf(line)),
      })),
  );
  if (lines.length === 0) return { found: false, lines: [], next: undefined };

  const timezone = settingsRead.timezone;
  const datedLines = lines.map((line) => ({
    line,
    window: bookingWindowOf(line, timezone),
  }));
  const lineWindows = datedLines.map(({ window }) => window);
  const agentIds = unique(
    compact(lines.flatMap((line) => [line.startAgentId, line.endAgentId])),
  );
  const today = todayDateInTz(timezone);
  const {
    demand,
    extra: [page, agents],
    lineStock,
  } = await readOrderStock(
    {
      lineIds: lines.map((line) => line.id),
      listingIds: unique(lines.map((line) => line.listingId)),
      timezone,
      today,
      view: "stock",
    },
    await pickerQuery(filter),
    from(tables.logistics_agents).where({ id: agentIds }).pick("id", "name"),
  );
  const agentById = byId(agents);
  const agentNameOf = (id: number | null) =>
    id === null ? null : requiredMapValue(agentById, id).name;
  const { items, active, holds, checkedOut, kitParents, next } =
    await pickerAvailability(page, demand, filter, lineWindows, today);
  const activeIntervalsByItem = claimsByItem(
    items,
    withBookingWindows(active, timezone),
    holds,
  );
  type PickerItem = (typeof items)[number];
  const sortedItems = sortedByString((item: PickerItem) => item.sku)(items);
  const usableItems = sortedItems.filter(isStockItemUsable);
  const holdsByItem = Map.groupBy(holds, (hold) => hold.stockItemId);
  const manualHolds: ManualHoldCandidate[] = sortedItems.flatMap((item) =>
    (holdsByItem.get(item.id) ?? []).map((hold) => ({
      ...pick(item, ["id", "locationId", "locationPath", "name", "sku"]),
      heldFor: hold.heldFor,
      holdId: hold.id,
      lastDay: hold.lastDay,
      quantity: hold.quantity,
      revision: hold.revision,
    })),
  );
  const freeByWindowKey = new Map(
    uniqueBy(bookingWindowKey)(lineWindows).map((window) => [
      bookingWindowKey(window),
      new Map(
        usableItems.map((item) => [
          item.id,
          freeQuantityOnWindow(
            item,
            activeIntervalsByItem.get(item.id) ?? [],
            [],
            window,
            today,
          ),
        ]),
      ),
    ]),
  );

  const results = datedLines.map(({ line, window }) => {
    const freeForWindow = requiredMapValue(
      freeByWindowKey,
      bookingWindowKey(window),
    );
    const stock = lineStock({
      listingAttendeeId: line.id,
      listingId: line.listingId,
      quantity: line.quantity,
      refunded: Boolean(line.refunded),
      window,
    });
    const isRecommended = (item: PickerItem) =>
      stock.outstanding.has(`item:${item.id}`) ||
      (item.poolId !== null && stock.outstanding.has(`pool:${item.poolId}`));
    const candidates = mapNotNullish((item: PickerItem) => {
      const freeQuantity = requiredMapValue(freeForWindow, item.id);
      if (freeQuantity <= 0) return null;
      return {
        ...pick(item, [
          "id",
          "locationPath",
          "name",
          "sku",
          "status",
          "trackingMode",
        ]),
        freeQuantity,
        hasRequiredKit: kitParents.has(item.id),
        onHand: onHandQuantityOf(item, checkedOut.get(item.id) ?? 0),
        recommended: isRecommended(item),
      } as const;
    })(usableItems);
    const hasUnassigned = stock.outstanding.size > 0;
    const forecastHref =
      window !== null && hasUnassigned
        ? `${adminPath("stockForecast", {})}?from=${encodeURIComponent(window.startDay)}&to=${encodeURIComponent(addDays(window.endDay, -1))}#plan-booking-${line.id}`
        : null;

    return {
      ...pick(line, [
        "endAt",
        "endTime",
        "listingDate",
        "listingName",
        "quantity",
        "startAt",
        "startTime",
      ]),
      ...stock,
      bookingRefunded: Boolean(line.refunded),
      candidates,
      endAgentName: agentNameOf(line.endAgentId),
      endDone: line.endDone === 1,
      forecastHref,
      listingAttendeeId: line.id,
      manualHolds,
      startAgentName: agentNameOf(line.startAgentId),
      startDone: line.startDone === 1,
      window,
    } as const;
  });
  return { found: page.length > 0, lines: results, next };
};
