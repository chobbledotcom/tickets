/** Static scenario fixtures for `StockSupplyConservation`. */

import { addDays } from "#shared/dates.ts";
import type { StockKitLink } from "#shared/stock/calculators.ts";
import type { computeStockForecast } from "#shared/stock/forecast/compute.ts";
import type { HoldInterval } from "#shared/stock/holds.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { testDate } from "#test-utils/dates.ts";
import {
  stockAllocation,
  stockCapacityLocation,
  stockDemandItem,
  stockForecastBooking,
  stockKitLink,
} from "#test-utils/stock-fixtures.ts";

type ForecastInput = Parameters<typeof computeStockForecast>[0];
export type ForecastAllocation = ForecastInput["allocations"][number];
export type ForecastBooking = ForecastInput["bookings"][number];
export type ForecastItem = ForecastInput["items"][number];

export type SupplyScenario = {
  readonly allocations: readonly ForecastAllocation[];
  readonly bookings: readonly ForecastBooking[];
  readonly checkEngine: boolean;
  readonly checkPlan: boolean;
  readonly checkTab: boolean;
  readonly holds: readonly HoldInterval[];
  readonly itemLinks: ForecastInput["itemLinks"];
  readonly items: readonly ForecastItem[];
  readonly kitLinks: readonly StockKitLink[];
  readonly name: string;
  readonly nodeBudget?: number | undefined;
  readonly observedDay: DateString;
  readonly poolLinks: ForecastInput["poolLinks"];
  readonly targetId: number;
  readonly targetKind: "item" | "pool";
  readonly today: DateString;
  readonly undatedBadHold: boolean;
};

export const BULK_UNIT_WEIGHT_G = 100;
export const SUPPLY_POOL = { id: 1, name: "Bell Tents" } as const;
export const SUPPLY_LOCATION = stockCapacityLocation(1, { maxWeightG: 5000 });

const dayWindow = (startDay: DateString) =>
  ({ endDay: addDays(startDay, 1), startDay }) as const;

/* jscpd:ignore-start -- static data, not code */
const TUE = testDate("2026-06-09");
const WED = testDate("2026-06-10");
const THU = testDate("2026-06-11");
const FRI = testDate("2026-06-12");
const DAY = testDate("2026-06-13");
const NEXT_DAY = testDate("2026-06-14");
/* jscpd:ignore-end */

const unit = (
  id: number,
  status: ForecastItem["status"] = "available",
): ForecastItem =>
  stockDemandItem(id, {
    name: `Tent ${id}`,
    poolId: SUPPLY_POOL.id,
    sku: `TENT-${id}`,
    status,
  });

const BULK: ForecastItem = stockDemandItem(3, {
  name: "Folding Chairs",
  quantity: 5,
  sku: "CHAIRS",
  trackingMode: "bulk",
});

const order = (
  id: number,
  listingId: number,
  opts?: Partial<Pick<ForecastBooking, "quantity" | "refunded" | "window">>,
): ForecastBooking =>
  stockForecastBooking(id, {
    listingId,
    listingName: `Listing ${listingId}`,
    window: dayWindow(DAY),
    ...opts,
  });

const alloc = (
  listingAttendeeId: number,
  stockItemId: number,
  quantity = 1,
  status: ForecastAllocation["status"] = "reserved",
): ForecastAllocation =>
  stockAllocation(listingAttendeeId, stockItemId, { quantity, status });

const SHARED_LINKS = {
  itemLinks: [{ listingId: 2, quantityRequired: 1, stockItemId: 1 }],
  poolLinks: [{ listingId: 1, poolId: SUPPLY_POOL.id, quantityRequired: 1 }],
} as const;

const scenario = (
  name: string,
  spec: Partial<SupplyScenario> &
    Pick<SupplyScenario, "bookings" | "items" | "targetId" | "targetKind">,
): SupplyScenario => ({
  ...SHARED_LINKS,
  allocations: [],
  checkEngine: true,
  checkPlan: false,
  checkTab: true,
  holds: [],
  kitLinks: [],
  observedDay: DAY,
  today: DAY,
  undatedBadHold: false,
  ...spec,
  name,
});

const bulkCables = (quantity: number, id = 3): ForecastItem =>
  stockDemandItem(id, {
    name: `Cables ${id}`,
    quantity,
    sku: `CBL-${id}`,
    trackingMode: "bulk",
  });

const weekendWindow = { endDay: addDays(NEXT_DAY, 1), startDay: DAY } as const;

const cableHolds: readonly HoldInterval[] = [
  { firstDay: FRI, lastDay: NEXT_DAY, quantity: 2, stockItemId: 3 },
  { firstDay: FRI, lastDay: DAY, quantity: 1, stockItemId: 3 },
];

const heldCables = (observedDay: DateString) =>
  scenario(`held_cables_${observedDay}`, {
    bookings: [order(1, 3, { quantity: 3, window: dayWindow(observedDay) })],
    holds: cableHolds,
    itemLinks: [{ listingId: 3, quantityRequired: 1, stockItemId: 3 }],
    items: [BULK],
    observedDay,
    poolLinks: [],
    targetId: 3,
    targetKind: "item",
    today: FRI,
  });

const heldSpeaker = (observedDay: DateString) =>
  scenario(`held_speaker_${observedDay}`, {
    bookings: [order(1, 1, { window: dayWindow(observedDay) })],
    holds: [{ firstDay: FRI, lastDay: DAY, quantity: 1, stockItemId: 1 }],
    itemLinks: [],
    items: [unit(1), BULK],
    observedDay,
    targetId: SUPPLY_POOL.id,
    targetKind: "pool",
    today: FRI,
  });

/* jscpd:ignore-start -- static data, not code */
export const SUPPLY_SCENARIOS: readonly SupplyScenario[] = [
  scenario("shared_unallocated", {
    bookings: [order(1, 1), order(2, 2)],
    items: [unit(1), unit(2), BULK],
    targetId: SUPPLY_POOL.id,
    targetKind: "pool",
  }),
  scenario("shared_direct_held", {
    allocations: [alloc(2, 1)],
    bookings: [order(1, 1), order(2, 2)],
    items: [unit(1, "reserved"), unit(2), BULK],
    targetId: SUPPLY_POOL.id,
    targetKind: "pool",
  }),
  scenario("shared_pool_saturated", {
    allocations: [alloc(1, 2), alloc(2, 1)],
    bookings: [order(1, 1), order(2, 2), order(3, 1)],
    items: [unit(1, "reserved"), unit(2, "reserved"), BULK],
    targetId: SUPPLY_POOL.id,
    targetKind: "pool",
  }),
  scenario("member_out_of_service", {
    allocations: [alloc(2, 1)],
    bookings: [order(1, 1), order(2, 2)],
    items: [unit(1, "maintenance"), unit(2), BULK],
    targetId: 1,
    targetKind: "item",
  }),
  scenario("bulk_checkout_vs_future_reserved", {
    allocations: [alloc(1, 3, 2, "checked_out"), alloc(2, 3, 2)],
    bookings: [
      order(1, 3, { quantity: 2 }),
      order(2, 3, { quantity: 2, window: dayWindow(NEXT_DAY) }),
      order(3, 3, { quantity: 1 }),
    ],
    itemLinks: [{ listingId: 3, quantityRequired: 1, stockItemId: 3 }],
    items: [unit(1), unit(2), BULK],
    poolLinks: [],
    targetId: 3,
    targetKind: "item",
  }),
  scenario("undated_out_of_service_alert", {
    allocations: [alloc(1, 1)],
    bookings: [order(1, 2, { window: null })],
    checkEngine: false,
    items: [unit(1, "maintenance"), unit(2), BULK],
    targetId: 1,
    targetKind: "item",
    undatedBadHold: true,
  }),
  scenario("refunded_booking_parity", {
    allocations: [alloc(1, 1)],
    bookings: [order(1, 2, { refunded: true })],
    checkEngine: false,
    items: [unit(1, "reserved"), unit(2), BULK],
    targetId: 1,
    targetKind: "item",
  }),
  scenario("kit_accessory_parity", {
    allocations: [alloc(1, 1), alloc(1, 3, 2)],
    bookings: [order(1, 2)],
    itemLinks: [{ listingId: 2, quantityRequired: 1, stockItemId: 1 }],
    items: [unit(1, "reserved"), unit(2), BULK],
    kitLinks: [stockKitLink(1, 3, { quantityRequired: 2 })],
    poolLinks: [],
    targetId: 1,
    targetKind: "item",
  }),
  scenario("early_loan_blocks_friday", {
    allocations: [alloc(1, 1, 1, "checked_out")],
    bookings: [
      order(1, 1, { window: dayWindow(DAY) }),
      order(2, 1, { window: dayWindow(FRI) }),
    ],
    itemLinks: [],
    items: [unit(1, "checked_out"), BULK],
    observedDay: FRI,
    targetId: SUPPLY_POOL.id,
    targetKind: "pool",
    today: THU,
  }),
  scenario("early_loan_counted_once_on_saturday", {
    allocations: [alloc(1, 1, 1, "checked_out")],
    bookings: [
      order(1, 1, { window: dayWindow(DAY) }),
      order(2, 1, { window: dayWindow(FRI) }),
    ],
    itemLinks: [],
    items: [unit(1, "checked_out"), BULK],
    observedDay: DAY,
    targetId: SUPPLY_POOL.id,
    targetKind: "pool",
    today: THU,
  }),
  scenario("overdue_loan_blocks_today", {
    allocations: [alloc(1, 1, 1, "checked_out")],
    bookings: [
      order(1, 1, { window: dayWindow(TUE) }),
      order(2, 1, { window: dayWindow(THU) }),
    ],
    itemLinks: [],
    items: [unit(1, "checked_out"), BULK],
    observedDay: THU,
    targetId: SUPPLY_POOL.id,
    targetKind: "pool",
    today: THU,
  }),
  scenario("overdue_loan_preserves_past_day", {
    allocations: [alloc(1, 1, 1, "checked_out")],
    bookings: [
      order(1, 1, { window: dayWindow(TUE) }),
      order(2, 1, { window: dayWindow(WED) }),
    ],
    itemLinks: [],
    items: [unit(1, "checked_out"), BULK],
    observedDay: WED,
    targetId: SUPPLY_POOL.id,
    targetKind: "pool",
    today: THU,
  }),
  scenario("cross_order_five_cables_suggested", {
    bookings: [
      order(1, 1, { window: weekendWindow }),
      order(2, 2, { window: dayWindow(NEXT_DAY) }),
    ],
    checkEngine: false,
    checkPlan: true,
    checkTab: false,
    items: [unit(1), unit(2), bulkCables(5)],
    kitLinks: [
      stockKitLink(1, 3, { quantityRequired: 2 }),
      stockKitLink(2, 3, { quantityRequired: 3 }),
    ],
    observedDay: NEXT_DAY,
    targetId: 3,
    targetKind: "item",
    today: THU,
  }),
  scenario("cross_order_four_cables_short", {
    bookings: [order(1, 1), order(2, 2)],
    checkEngine: false,
    checkPlan: true,
    checkTab: false,
    items: [unit(1), unit(2), bulkCables(4)],
    kitLinks: [
      stockKitLink(1, 3, { quantityRequired: 2 }),
      stockKitLink(2, 3, { quantityRequired: 3 }),
    ],
    observedDay: DAY,
    targetId: 3,
    targetKind: "item",
    today: THU,
  }),
  scenario("cross_order_backtrack_succeeds", {
    bookings: [order(1, 1)],
    checkEngine: false,
    checkPlan: true,
    checkTab: false,
    itemLinks: [],
    items: [unit(1), unit(2), bulkCables(2)],
    kitLinks: [
      stockKitLink(1, 3, { quantityRequired: 4 }),
      stockKitLink(2, 3, { quantityRequired: 2 }),
    ],
    observedDay: DAY,
    targetId: 3,
    targetKind: "item",
    today: THU,
  }),
  scenario("cross_order_incompatible_no_shortage", {
    bookings: [order(1, 1)],
    checkEngine: false,
    checkPlan: true,
    checkTab: false,
    itemLinks: [],
    items: [unit(1), unit(2), bulkCables(1, 3), bulkCables(1, 4)],
    kitLinks: [
      stockKitLink(1, 3, { quantityRequired: 2 }),
      stockKitLink(2, 4, { quantityRequired: 2 }),
    ],
    observedDay: DAY,
    targetId: SUPPLY_POOL.id,
    targetKind: "pool",
    today: THU,
  }),
  scenario("cross_order_budget_not_verified", {
    bookings: [order(1, 1)],
    checkEngine: false,
    checkPlan: true,
    checkTab: false,
    itemLinks: [],
    items: [unit(1), unit(2), bulkCables(2)],
    kitLinks: [
      stockKitLink(1, 3, { quantityRequired: 4 }),
      stockKitLink(2, 3, { quantityRequired: 2 }),
    ],
    nodeBudget: 1,
    observedDay: DAY,
    targetId: SUPPLY_POOL.id,
    targetKind: "pool",
    today: THU,
  }),
  scenario("five_cables_three_out_one_reserved_friday", {
    allocations: [alloc(1, 3, 3, "checked_out"), alloc(2, 3, 1, "reserved")],
    bookings: [
      order(1, 3, { quantity: 3, window: dayWindow(FRI) }),
      order(2, 3, { quantity: 1, window: dayWindow(FRI) }),
    ],
    itemLinks: [{ listingId: 3, quantityRequired: 1, stockItemId: 3 }],
    items: [unit(1), unit(2), BULK],
    observedDay: FRI,
    poolLinks: [],
    targetId: 3,
    targetKind: "item",
    today: THU,
  }),
  heldCables(DAY),
  heldCables(NEXT_DAY),
  heldCables(addDays(NEXT_DAY, 1)),
  heldSpeaker(DAY),
  heldSpeaker(NEXT_DAY),
  scenario("fixed_b_is_not_an_accessory", {
    allocations: [alloc(1, 2)],
    bookings: [order(1, 1, { quantity: 2 })],
    checkEngine: false,
    checkPlan: true,
    checkTab: false,
    itemLinks: [],
    items: [unit(1), unit(2, "reserved"), BULK],
    kitLinks: [stockKitLink(1, 2)],
    targetId: 2,
    targetKind: "item",
  }),
  scenario("kit_hold_on_first_day", {
    bookings: [order(1, 1, { window: weekendWindow })],
    checkEngine: false,
    checkPlan: true,
    checkTab: false,
    holds: cableHolds,
    itemLinks: [],
    items: [unit(1), unit(2), BULK],
    kitLinks: [
      stockKitLink(1, 3, { quantityRequired: 3 }),
      stockKitLink(2, 3, { quantityRequired: 2 }),
    ],
    observedDay: NEXT_DAY,
    targetId: 3,
    targetKind: "item",
    today: FRI,
  }),
  scenario("either_speaker", {
    bookings: [order(1, 1)],
    checkPlan: true,
    itemLinks: [],
    items: [unit(1), unit(2), BULK],
    targetId: SUPPLY_POOL.id,
    targetKind: "pool",
  }),
];
/* jscpd:ignore-end */
