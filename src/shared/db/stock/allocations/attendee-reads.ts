/** Read projection for `/admin/attendees/:attendeeId/stock`. */

import { pick } from "@std/collections/pick";
import { refundedForBooking, refundedRowOf } from "#db/attendees/select.ts";
import { readBatchPrimary } from "#db/read.ts";
import { equal, greaterThan, inQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  bookingLineBaseSelect,
  customerBookingRows,
} from "#db/stock/allocations/guards.ts";
import {
  demandReads,
  pickerAvailability,
  pickerQuery,
  type StockPicker,
} from "#db/stock/allocations/picker.ts";
import {
  type ActiveBookingAllocation,
  attendeeAllocations,
  bookingAllocationColumns,
  newestFirst,
} from "#db/stock/allocations/reads.ts";
import { stockPoolsWhere } from "#db/stock/listing-links.ts";
import { poolListingLinks } from "#db/stock/pools.ts";
import {
  byId,
  compact,
  mapNotNullish,
  partition,
  requiredMapValue,
  unique,
  uniqueBy,
} from "#fp";
import { sortedByString } from "#fp-strings";
import { adminPath } from "#shared/admin-surface.ts";
import { addDays } from "#shared/dates.ts";
import { peakOverlappingQuantity } from "#shared/stock/allocations/custody-calendar.ts";
import {
  type BookingWindow,
  bookingWindowOf,
  groupAllocationsByItem,
  hasManualHold,
  type StockBookingDates,
} from "#shared/stock/allocations/rules.ts";
import {
  onHandQuantityOf,
  type StockItemCoreFields,
} from "#shared/stock/calculators.ts";
import {
  bookingRequirementsOf,
  creditableAllocationOf,
  creditBookingAllocations,
  parseResourceKey,
  type StockResourceSummary,
} from "#shared/stock/forecast/demand.ts";
import { stockItemLabel } from "#shared/stock/format.ts";
import {
  KitQuantityOverflow,
  readKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import {
  isAllocationActive,
  isStockItemUsable,
} from "#shared/stock/machines.ts";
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
  /** @unread-fields dynamic-read: stockItemIdentityColumns reads quantity generically. */
  readonly quantity: number;
  readonly revision: number;
};

type BookingStockRequirement = StockResourceSummary & {
  readonly required: number;
};

export type AttendeeStockLineView = StockBookingDates & {
  readonly allocations: readonly ActiveBookingAllocation[];
  readonly candidates: readonly BookingPickerCandidate[];
  readonly endAgentName: string | null;
  readonly endDone: boolean;
  readonly endTime: string;
  readonly forecastHref: string | null;
  readonly listingAttendeeId: number;
  readonly listingName: string;
  readonly manualHolds: readonly ManualHoldCandidate[];
  readonly overflowItemId: number | null;
  readonly quantity: number;
  readonly requirements: readonly BookingStockRequirement[];
  readonly startAgentName: string | null;
  readonly startDone: boolean;
  readonly startTime: string;
  readonly window: BookingWindow;
};

const bookingWindowKey = (window: BookingWindow): string =>
  window === null ? "" : `${window.startDay}|${window.endDay}`;

/** Each booking date range shares one page of stock choices. Manually held
 *  items are kept out of ordinary assignment choices and listed separately. */
export const loadAttendeeStockTabData = async (
  attendeeId: number,
  filter: StockPicker,
): Promise<{
  lines: AttendeeStockLineView[];
  next: number | undefined;
  found: boolean;
}> => {
  const [lines, allocs] = await readBatchPrimary([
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
    attendeeAllocations(attendeeId)
      .orderBy(newestFirst)
      .select(bookingAllocationColumns),
  ]);
  if (lines.length === 0) return { found: false, lines: [], next: undefined };

  const timezone = settingsRead.timezone;
  const datedLines = lines.map((line) => ({
    line,
    window: bookingWindowOf(line, timezone),
  }));
  const lineWindows = datedLines.map(({ window }) => window);
  const lineListingIds = unique(lines.map((line) => line.listingId));
  const agentIds = unique(
    compact(lines.flatMap((line) => [line.startAgentId, line.endAgentId])),
  );
  const [demand, kitLinks, names, page, poolLinks, itemLinks, pools, agents] =
    await readBatchPrimary([
      ...demandReads(lineListingIds),
      await pickerQuery(filter),
      from(tables.stock_pool_listings)
        .where({ listingId: lineListingIds })
        .everyColumn(),
      from(tables.stock_item_listings)
        .where({ listingId: lineListingIds })
        .everyColumn(),
      stockPoolsWhere((pool) =>
        inQuery(pool.id, poolListingLinks.linkedParentIds(lineListingIds)),
      ),
      from(tables.logistics_agents).where({ id: agentIds }).pick("id", "name"),
    ]);

  const poolById = byId(pools);
  const itemById = byId(names);
  const agentById = byId(agents);
  const agentNameOf = (id: number | null) =>
    id === null ? null : requiredMapValue(agentById, id).name;
  const requirementsFor = bookingRequirementsOf(
    { itemLinks, items: demand, kitLinks, poolLinks },
    byId(demand),
  );
  const allocsByLine = Map.groupBy(allocs, (alloc) => alloc.listingAttendeeId);
  const { items, active, activeItemIds, checkedOut, kitParents, next } =
    await pickerAvailability(page, demand, filter, lineWindows);
  const activeIntervalsByItem = groupAllocationsByItem(active, timezone);
  type PickerItem = (typeof items)[number];
  const sortedItems = sortedByString((item: PickerItem) => item.sku)(items);
  const [heldItems, ordinaryItems] = partition((item: PickerItem) =>
    hasManualHold(item, activeItemIds.has(item.id)),
  )(sortedItems);
  const usableItems = ordinaryItems.filter(isStockItemUsable);
  const today = todayDateInTz(timezone);
  // Compute overlap peaks once per distinct booking window across all lines.
  const freeByWindowKey = new Map(
    uniqueBy(bookingWindowKey)(lineWindows).map((window) => [
      bookingWindowKey(window),
      new Map(
        usableItems.map((item) => [
          item.id,
          item.quantity -
            peakOverlappingQuantity(
              activeIntervalsByItem.get(item.id) ?? [],
              window,
              today,
            ).peak,
        ]),
      ),
    ]),
  );

  const results = datedLines.map(({ line, window }) => {
    const freeForWindow = requiredMapValue(
      freeByWindowKey,
      bookingWindowKey(window),
    );
    const lineAllocs = allocsByLine.get(line.id) ?? [];
    const activeLineAllocs = lineAllocs.filter(isAllocationActive);
    const needs = readKitQuantity(() =>
      requirementsFor({
        committedAllocations: activeLineAllocs,
        listingId: line.listingId,
        quantity: line.quantity,
        refunded: Boolean(line.refunded),
      }),
    );
    const overflowItemId =
      needs instanceof KitQuantityOverflow ? needs.itemId : null;
    const expected =
      needs instanceof KitQuantityOverflow ? new Map<never, never>() : needs;
    const assigned = creditBookingAllocations(
      expected,
      activeLineAllocs.flatMap((row) =>
        creditableAllocationOf(
          {
            id: row.stockItemId,
            poolId: row.poolId,
            status: row.itemStatus,
            trackingMode: row.trackingMode,
          },
          row.quantity,
        ),
      ),
    );
    const requirements = [...expected.entries()].map(([key, required]) => {
      const { id, kind } = parseResourceKey(key);
      const allocated = assigned.get(key) ?? 0;
      if (kind === "pool") {
        return {
          allocated,
          id,
          kind,
          name: requiredMapValue(poolById, id).name,
          required,
        };
      }
      const item = requiredMapValue(itemById, id);
      return {
        allocated,
        id,
        kind,
        name: stockItemLabel(item),
        required,
      };
    });
    const isRecommended = (item: PickerItem) =>
      expected.has(`item:${item.id}`) ||
      (item.poolId !== null && expected.has(`pool:${item.poolId}`));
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
    const manualHolds: ManualHoldCandidate[] = heldItems.map((item) =>
      pick(item, ["id", "locationPath", "name", "quantity", "revision", "sku"]),
    );

    const hasUnassigned = requirements.some(
      (req) => req.allocated < req.required,
    );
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
      allocations: lineAllocs,
      candidates,
      endAgentName: agentNameOf(line.endAgentId),
      endDone: line.endDone === 1,
      forecastHref,
      listingAttendeeId: line.id,
      manualHolds,
      overflowItemId,
      requirements,
      startAgentName: agentNameOf(line.startAgentId),
      startDone: line.startDone === 1,
      window,
    } as const;
  });
  return { found: page.length > 0, lines: results, next };
};
