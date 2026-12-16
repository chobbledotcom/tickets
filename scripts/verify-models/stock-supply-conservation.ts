/**
 * Pure production-function observer for `verification/StockSupplyConservation.tla`.
 * Runs `computeStockForecast`, `bookingRequirementsOf`, `creditBookingAllocations`,
 * `checkNewAllocationForItem`, and `locationCapacities` across twelve warehouse
 * scenarios and emits TLA+ facts plus five regression negative controls.
 */

import { pick } from "@std/collections/pick";
import { byId, requiredMapValue, sumOf } from "#fp";
import {
  modelDataFor,
  type TlaFact,
  tlaFactModuleFor,
} from "#scripts/verify-models/data.ts";
import {
  BULK_UNIT_WEIGHT_G,
  type ForecastAllocation,
  type ForecastItem,
  SUPPLY_LOCATION,
  SUPPLY_POOL,
  SUPPLY_SCENARIOS,
  type SupplyScenario,
} from "#scripts/verify-models/stock-supply-scenarios.ts";
import { addDays } from "#shared/dates.ts";
import { requireValue } from "#shared/required-value.ts";
import { checkNewAllocationForItem } from "#shared/stock/allocation-checks.ts";
import {
  type ActiveAllocationInterval,
  manualReservationOf,
  windowCoversDay,
} from "#shared/stock/allocations.ts";
import { locationCapacities } from "#shared/stock/calculators.ts";
import { extraCustodyCoversDay } from "#shared/stock/custody-calendar.ts";
import {
  bookingRequirementsOf,
  creditableAllocationOf,
  creditBookingAllocations,
} from "#shared/stock/demand.ts";
import { computeStockForecast } from "#shared/stock/forecast.ts";
import { isStockItemUsable } from "#shared/stock/machines.ts";

/* jscpd:ignore-start -- static TLA schema fields */
const supplyFields = {
  alertCount: "Int",
  bulkCheckedOutQty: "Int",
  bulkStoredQty: "Int",
  checkEngine: "Bool",
  dayAlertCount: "Int",
  engineCanAssign: "Bool",
  extraCustodyHeld: "Int",
  forecastAllocated: "Int",
  forecastNeeded: "Int",
  forecastUnassigned: "Int",
  hasExtraHold: "Bool",
  itemSupply: "Int",
  onHandQty: "Int",
  onHandWeightG: "Int",
  physicalUsable: "Int",
  poolDemanded: "Bool",
  poolSupply: "Int",
  shortage: "Int",
  tabAllocated: "Int",
  tabRequired: "Int",
  tabUnassigned: "Int",
  targetAllocated: "Int",
  targetNeeded: "Int",
  targetSupply: "Int",
  undatedAlertCount: "Int",
  undatedBadHold: "Bool",
} as const;
/* jscpd:ignore-end */

type SupplyFact = TlaFact<typeof supplyFields>;

const activeIntervalsByItem = (
  allocations: readonly ForecastAllocation[],
  bookingById: ReadonlyMap<number, SupplyScenario["bookings"][number]>,
): ReadonlyMap<number, readonly ActiveAllocationInterval[]> =>
  Map.groupBy(
    allocations.map((row) => ({
      ...pick(row, ["quantity", "status", "stockItemId"]),
      window: requiredMapValue(bookingById, row.listingAttendeeId).window,
    })),
    (row) => row.stockItemId,
  );

const observeScenario = (entry: SupplyScenario): SupplyFact => {
  const catalogLinks = pick(entry, [
    "itemLinks",
    "items",
    "kitLinks",
    "poolLinks",
  ]);
  const forecast = computeStockForecast({
    ...catalogLinks,
    allocations: entry.allocations,
    bookings: entry.bookings,
    days: [entry.observedDay],
    pools: [SUPPLY_POOL],
    today: entry.today,
  });
  const day = requireValue(forecast.days[0], "Missing forecast day");
  const itemById = byId(entry.items);
  const bookingById = new Map(
    entry.bookings.map((row) => [row.listingAttendeeId, row]),
  );
  const requirementsFor = bookingRequirementsOf(catalogLinks, itemById);
  const allocsByBooking = Map.groupBy(
    entry.allocations,
    (row) => row.listingAttendeeId,
  );
  const dayBookings = entry.bookings.filter((row) =>
    windowCoversDay(row.window, entry.observedDay),
  );
  const tabTotals = dayBookings.reduce(
    (acc, row) => {
      const expected = requirementsFor(row);
      const credited = creditBookingAllocations(
        expected,
        (allocsByBooking.get(row.listingAttendeeId) ?? []).flatMap((a) =>
          creditableAllocationOf(
            requiredMapValue(itemById, a.stockItemId),
            a.quantity,
          ),
        ),
      );
      const reqEntries = [...expected.entries()];
      type ReqEntry = (typeof reqEntries)[number];
      const required = sumOf(([, qty]: ReqEntry) => qty)(reqEntries);
      const allocated = sumOf(([key]: ReqEntry) => credited.get(key) ?? 0)(
        reqEntries,
      );
      const unassigned = sumOf(([key, qty]: ReqEntry) =>
        Math.max(0, qty - (credited.get(key) ?? 0)),
      )(reqEntries);
      return {
        allocated: acc.allocated + allocated,
        required: acc.required + required,
        unassigned: acc.unassigned + unassigned,
      };
    },
    { allocated: 0, required: 0, unassigned: 0 },
  );

  const dayResources = day.resources;
  const physicalUsable = sumOf((item: ForecastItem) =>
    item.poolId === SUPPLY_POOL.id && isStockItemUsable(item)
      ? item.quantity
      : 0,
  )(entry.items);
  const extraCustodyHeld = sumOf((row: ForecastAllocation) => {
    if (row.status !== "checked_out") return 0;
    const item = requiredMapValue(itemById, row.stockItemId);
    if (item.poolId !== SUPPLY_POOL.id || !isStockItemUsable(item)) return 0;
    const booking = requiredMapValue(bookingById, row.listingAttendeeId);
    return extraCustodyCoversDay(booking.window, entry.today, entry.observedDay)
      ? row.quantity
      : 0;
  })(entry.allocations);
  const itemSupply = sumOf((res: (typeof dayResources)[number]) =>
    res.kind === "item" &&
    requiredMapValue(itemById, res.id).poolId === SUPPLY_POOL.id
      ? res.usableSupply
      : 0,
  )(dayResources);
  const poolRow = dayResources.find(
    (res) => res.kind === "pool" && res.id === SUPPLY_POOL.id,
  );
  const targetRow = dayResources.find(
    (res) => res.kind === entry.targetKind && res.id === entry.targetId,
  );
  const intervals = activeIntervalsByItem(entry.allocations, bookingById);
  const observedWindow = {
    endDay: addDays(entry.observedDay, 1),
    startDay: entry.observedDay,
  };
  const candidateItems =
    entry.targetKind === "pool"
      ? entry.items.filter((item) => item.poolId === entry.targetId)
      : entry.items.filter((item) => item.id === entry.targetId);
  const engineCanAssign = candidateItems.some((item) => {
    const existingActive = intervals.get(item.id) ?? [];
    return checkNewAllocationForItem({
      existingActive,
      item,
      manualHold: manualReservationOf(item, existingActive),
      requestedQuantity: 1,
      targetStatus: "reserved",
      targetWindow: observedWindow,
      today: entry.today,
    }).ok;
  });

  const bulkRow = requireValue(
    entry.items.find((item) => item.trackingMode === "bulk"),
    "Missing bulk scenario item",
  );
  const bulkCheckedOutQty = sumOf((row: ForecastAllocation) =>
    row.stockItemId === bulkRow.id && row.status === "checked_out"
      ? row.quantity
      : 0,
  )(entry.allocations);
  const checkedOutByItem = new Map(
    bulkCheckedOutQty > 0 ? [[bulkRow.id, bulkCheckedOutQty]] : [],
  );
  const cap = requiredMapValue(
    locationCapacities(
      [SUPPLY_LOCATION],
      [
        {
          ...bulkRow,
          heightMm: null,
          lengthMm: null,
          locationId: SUPPLY_LOCATION.id,
          weightG: BULK_UNIT_WEIGHT_G,
          widthMm: null,
        },
      ],
      [],
      checkedOutByItem,
    ),
    SUPPLY_LOCATION.id,
  );

  const targetMetrics =
    targetRow === undefined
      ? { shortage: 0, targetAllocated: 0, targetNeeded: 0, targetSupply: 0 }
      : {
          shortage: targetRow.shortage,
          targetAllocated: targetRow.allocated,
          targetNeeded: targetRow.needed,
          targetSupply: targetRow.usableSupply,
        };

  return {
    alertCount: forecast.alertCount,
    bulkCheckedOutQty,
    bulkStoredQty: bulkRow.quantity,
    checkEngine: entry.checkEngine,
    dayAlertCount: day.alerts.length,
    engineCanAssign,
    extraCustodyHeld,
    forecastAllocated: sumOf(
      (res: (typeof dayResources)[number]) => res.allocated,
    )(dayResources),
    forecastNeeded: sumOf((res: (typeof dayResources)[number]) => res.needed)(
      dayResources,
    ),
    forecastUnassigned: sumOf(
      (res: (typeof dayResources)[number]) => res.unassigned,
    )(dayResources),
    hasExtraHold: entry.hasExtraHold,
    itemSupply,
    onHandQty: cap.totalQuantity,
    onHandWeightG: cap.weightG.used,
    physicalUsable,
    poolDemanded: poolRow !== undefined,
    poolSupply: poolRow?.usableSupply ?? 0,
    tabAllocated: tabTotals.allocated,
    tabRequired: tabTotals.required,
    tabUnassigned: tabTotals.unassigned,
    ...targetMetrics,
    undatedAlertCount: forecast.undatedAlerts.length,
    undatedBadHold: entry.undatedBadHold,
  };
};

/** Production facts for all twelve scenarios, in scenario order. */
const SUPPLY_FACTS: readonly SupplyFact[] =
  SUPPLY_SCENARIOS.map(observeScenario);

const moduleFor = tlaFactModuleFor(
  "StockSupplyConservationData",
  "SupplyFacts",
  supplyFields,
  () => [`BULK_UNIT_WEIGHT_G == ${BULK_UNIT_WEIGHT_G}`],
);

const supplyControl = (name: string, patch: Partial<SupplyFact>) =>
  modelDataFor(() => {
    const index = SUPPLY_SCENARIOS.findIndex((entry) => entry.name === name);
    const target = requireValue(
      SUPPLY_FACTS[index],
      `Missing scenario ${name}`,
    );
    return moduleFor(SUPPLY_FACTS.with(index, { ...target, ...patch }));
  });

export const stockSupplyConservationModelData = modelDataFor(() =>
  moduleFor(SUPPLY_FACTS),
);

/** Control 1 (P1.1): double-count a pool member across direct and pool rows. */
export const doubleCountedSupplyData = supplyControl("shared_unallocated", {
  poolSupply: 2,
});

/** Control 2 (P1.4): ignore physically checked-out bulk stock on shelf capacity. */
export const bulkOnHandIgnoresCheckoutData = supplyControl(
  "bulk_checkout_vs_future_reserved",
  { onHandQty: 5, onHandWeightG: 500 },
);

/** Control 3 (P2.3): silently drop an alert on an undated active allocation. */
export const undatedAlertDroppedData = supplyControl(
  "undated_out_of_service_alert",
  { alertCount: 0, undatedAlertCount: 0 },
);

/** Control 4 (P2.1): Attendee Stock tab omits required kit accessory demand. */
export const tabForecastMismatchData = supplyControl("kit_accessory_parity", {
  tabRequired: 1,
});

/** Control 5 (Slice B): forecast ignores an early loan on the intervening day. */
export const ignoreEarlyLoanData = supplyControl("early_loan_blocks_friday", {
  poolSupply: 1,
  shortage: 0,
  targetSupply: 1,
});
