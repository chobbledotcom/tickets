/**
 * Pure production-function observer for `verification/StockSupplyConservation.tla`.
 * Runs `computeStockForecast`, `bookingRequirementsOf`, `creditBookingAllocations`,
 * `checkNewAllocationForItem`, and `locationCapacities` across eight warehouse
 * scenarios and emits TLA+ facts plus four regression negative controls.
 */

import { pick } from "@std/collections/pick";
import { byId, requiredMapValue, sumOf } from "#fp";
import {
  modelDataFor,
  type TlaFact,
  tlaFactModuleFor,
} from "#scripts/verify-models/data.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  type ActiveAllocationInterval,
  checkNewAllocationForItem,
} from "#shared/stock/allocations.ts";
import {
  locationCapacities,
  type StockCapacityLocation,
  type StockKitLink,
} from "#shared/stock/calculators.ts";
import {
  bookingRequirementsOf,
  creditableAllocationOf,
  creditBookingAllocations,
} from "#shared/stock/demand.ts";
import { computeStockForecast } from "#shared/stock/forecast.ts";
import { isStockItemUsable } from "#shared/stock/machines.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";

type ForecastInput = Parameters<typeof computeStockForecast>[0];
type ForecastAllocation = ForecastInput["allocations"][number];
type ForecastBooking = ForecastInput["bookings"][number];
type ForecastItem = ForecastInput["items"][number];

export const BULK_UNIT_WEIGHT_G = 100;
const DAY = parseDateStringOrThrow("2026-06-13", "supply model day");
const NEXT_DAY = parseDateStringOrThrow("2026-06-14", "supply model next day");
const DAY_AFTER = parseDateStringOrThrow("2026-06-15", "supply model day 3");
const DAY_WINDOW = { endDay: NEXT_DAY, startDay: DAY } as const;
const NEXT_WINDOW = { endDay: DAY_AFTER, startDay: NEXT_DAY } as const;

/* jscpd:ignore-start -- static TLA schema fields */
const supplyFields = {
  alertCount: "Int",
  bulkCheckedOutQty: "Int",
  bulkStoredQty: "Int",
  checkEngine: "Bool",
  dayAlertCount: "Int",
  engineCanAssign: "Bool",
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

export type SupplyFact = TlaFact<typeof supplyFields>;

type SupplyScenario = {
  readonly allocations: readonly ForecastAllocation[];
  readonly bookings: readonly ForecastBooking[];
  readonly checkEngine: boolean;
  readonly hasExtraHold: boolean;
  readonly itemLinks: ForecastInput["itemLinks"];
  readonly items: readonly ForecastItem[];
  readonly kitLinks: readonly StockKitLink[];
  readonly name: string;
  readonly poolLinks: ForecastInput["poolLinks"];
  readonly targetId: number;
  readonly targetKind: "item" | "pool";
  readonly undatedBadHold: boolean;
};

const POOL = { id: 1, name: "Bell Tents" } as const;
const LOCATION: StockCapacityLocation = {
  id: 1,
  innerHeightMm: null,
  innerLengthMm: null,
  innerWidthMm: null,
  maxVolumeCm3: null,
  maxWeightG: 5000,
  parentId: null,
};

const unit = (
  id: number,
  status: ForecastItem["status"] = "available",
): ForecastItem => ({
  id,
  name: `Tent ${id}`,
  poolId: POOL.id,
  quantity: 1,
  sku: `TENT-${id}`,
  status,
  trackingMode: "unit",
});

const bulk = (quantity = 5): ForecastItem => ({
  id: 3,
  name: "Folding Chairs",
  poolId: null,
  quantity,
  sku: "CHAIRS",
  status: "available",
  trackingMode: "bulk",
});

const order = (
  id: number,
  listingId: number,
  opts: {
    readonly quantity?: number;
    readonly refunded?: boolean;
    readonly window?: ForecastBooking["window"];
  } = {},
): ForecastBooking => ({
  attendeeId: id,
  attendeeName: `Guest ${id}`,
  listingAttendeeId: id,
  listingId,
  listingName: `Listing ${listingId}`,
  quantity: opts.quantity ?? 1,
  refunded: opts.refunded ?? false,
  window: "window" in opts ? (opts.window ?? null) : DAY_WINDOW,
});

const alloc = (
  listingAttendeeId: number,
  stockItemId: number,
  quantity = 1,
  status: ForecastAllocation["status"] = "reserved",
): ForecastAllocation => ({ listingAttendeeId, quantity, status, stockItemId });

const SHARED_LINKS = {
  itemLinks: [{ listingId: 2, quantityRequired: 1, stockItemId: 1 }],
  poolLinks: [{ listingId: 1, poolId: POOL.id, quantityRequired: 1 }],
} as const;

const scenario = (
  name: string,
  spec: Partial<SupplyScenario> &
    Pick<SupplyScenario, "bookings" | "items" | "targetId" | "targetKind">,
): SupplyScenario => ({
  ...SHARED_LINKS,
  allocations: [],
  checkEngine: true,
  hasExtraHold: false,
  kitLinks: [],
  undatedBadHold: false,
  ...spec,
  name,
});

/* jscpd:ignore-start -- static data, not code */
const SCENARIOS: readonly SupplyScenario[] = [
  scenario("shared_unallocated", {
    bookings: [order(1, 1), order(2, 2)],
    items: [unit(1), unit(2), bulk()],
    targetId: POOL.id,
    targetKind: "pool",
  }),
  scenario("shared_direct_held", {
    allocations: [alloc(2, 1)],
    bookings: [order(1, 1), order(2, 2)],
    items: [unit(1, "reserved"), unit(2), bulk()],
    targetId: POOL.id,
    targetKind: "pool",
  }),
  scenario("shared_pool_saturated", {
    allocations: [alloc(1, 2), alloc(2, 1)],
    bookings: [order(1, 1), order(2, 2), order(3, 1)],
    items: [unit(1, "reserved"), unit(2, "reserved"), bulk()],
    targetId: POOL.id,
    targetKind: "pool",
  }),
  scenario("member_out_of_service", {
    allocations: [alloc(2, 1)],
    bookings: [order(1, 1), order(2, 2)],
    items: [unit(1, "maintenance"), unit(2), bulk()],
    targetId: 1,
    targetKind: "item",
  }),
  scenario("bulk_checkout_vs_future_reserved", {
    allocations: [alloc(1, 3, 2, "checked_out"), alloc(2, 3, 2)],
    bookings: [
      order(1, 3, { quantity: 2 }),
      order(2, 3, { quantity: 2, window: NEXT_WINDOW }),
      order(3, 3, { quantity: 1 }),
    ],
    itemLinks: [{ listingId: 3, quantityRequired: 1, stockItemId: 3 }],
    items: [unit(1), unit(2), bulk(5)],
    poolLinks: [],
    targetId: 3,
    targetKind: "item",
  }),
  scenario("undated_out_of_service_alert", {
    allocations: [alloc(1, 1)],
    bookings: [order(1, 2, { window: null })],
    checkEngine: false,
    items: [unit(1, "maintenance"), unit(2), bulk()],
    targetId: 1,
    targetKind: "item",
    undatedBadHold: true,
  }),
  scenario("refunded_booking_parity", {
    allocations: [alloc(1, 1)],
    bookings: [order(1, 2, { refunded: true })],
    checkEngine: false,
    hasExtraHold: true,
    items: [unit(1, "reserved"), unit(2), bulk()],
    targetId: 1,
    targetKind: "item",
  }),
  scenario("kit_accessory_parity", {
    allocations: [alloc(1, 1), alloc(1, 3, 2)],
    bookings: [order(1, 2)],
    itemLinks: [{ listingId: 2, quantityRequired: 1, stockItemId: 1 }],
    items: [unit(1, "reserved"), unit(2), bulk(5)],
    kitLinks: [
      {
        accessoryItemId: 3,
        packedInsideParent: false,
        parentItemId: 1,
        quantityRequired: 2,
        requiredInKit: true,
      },
    ],
    poolLinks: [],
    targetId: 1,
    targetKind: "item",
  }),
];
/* jscpd:ignore-end */

const activeIntervalsByItem = (
  entry: SupplyScenario,
): ReadonlyMap<number, readonly ActiveAllocationInterval[]> => {
  const bookingById = new Map(
    entry.bookings.map((row) => [row.listingAttendeeId, row]),
  );
  return Map.groupBy(
    entry.allocations.map((row) => ({
      ...pick(row, ["quantity", "status", "stockItemId"]),
      window: requiredMapValue(bookingById, row.listingAttendeeId).window,
    })),
    (row) => row.stockItemId,
  );
};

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
    days: [DAY],
    pools: [POOL],
    today: DAY,
  });
  const day = requireValue(forecast.days[0], "Missing forecast day");
  const itemById = byId(entry.items);
  const requirementsFor = bookingRequirementsOf(catalogLinks, itemById);
  const allocsByBooking = Map.groupBy(
    entry.allocations,
    (row) => row.listingAttendeeId,
  );
  const dayBookings = entry.bookings.filter(
    (row) =>
      row.window !== null &&
      row.window.startDay <= DAY &&
      row.window.endDay > DAY,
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
    item.poolId === POOL.id && isStockItemUsable(item) ? item.quantity : 0,
  )(entry.items);
  const itemSupply = sumOf((res: (typeof dayResources)[number]) =>
    res.kind === "item" && requiredMapValue(itemById, res.id).poolId === POOL.id
      ? res.usableSupply
      : 0,
  )(dayResources);
  const poolRow = dayResources.find(
    (res) => res.kind === "pool" && res.id === POOL.id,
  );
  const targetRow = dayResources.find(
    (res) => res.kind === entry.targetKind && res.id === entry.targetId,
  );
  const intervals = activeIntervalsByItem(entry);
  const candidateItems =
    entry.targetKind === "pool"
      ? entry.items.filter((item) => item.poolId === entry.targetId)
      : entry.items.filter((item) => item.id === entry.targetId);
  const engineCanAssign = candidateItems.some(
    (item) =>
      checkNewAllocationForItem({
        existingActive: intervals.get(item.id) ?? [],
        item,
        requestedQuantity: 1,
        targetStatus: "reserved",
        targetWindow: DAY_WINDOW,
      }).ok,
  );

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
      [LOCATION],
      [
        {
          ...bulkRow,
          heightMm: null,
          lengthMm: null,
          locationId: LOCATION.id,
          weightG: BULK_UNIT_WEIGHT_G,
          widthMm: null,
        },
      ],
      [],
      checkedOutByItem,
    ),
    LOCATION.id,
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

/** Production facts for all eight scenarios, in scenario order. */
export const SUPPLY_FACTS: readonly SupplyFact[] =
  SCENARIOS.map(observeScenario);

const moduleFor = tlaFactModuleFor(
  "StockSupplyConservationData",
  "SupplyFacts",
  supplyFields,
  (facts) => [
    `BULK_UNIT_WEIGHT_G == ${BULK_UNIT_WEIGHT_G}`,
    `SupplyScenarioCount == ${facts.length}`,
  ],
);

const supplyControl = (name: string, patch: Partial<SupplyFact>) =>
  modelDataFor(() => {
    const index = SCENARIOS.findIndex((entry) => entry.name === name);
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
