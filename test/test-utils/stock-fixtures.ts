import type {
  ActiveAllocationInterval,
  AllocationCoreFields,
  BookingWindow,
} from "#shared/stock/allocations/rules.ts";
import type {
  StockCapacityLocation,
  StockKitLink,
  StockMeasureItem,
} from "#shared/stock/calculators.ts";
import type { computeStockForecast } from "#shared/stock/forecast/compute.ts";
import type { DemandItem } from "#shared/stock/forecast/demand.ts";
import type { AllocationCreateStatus } from "#shared/stock/machines.ts";
import type { PlanBooking } from "#shared/stock/plan/result.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";

export type StockForecastBooking = Parameters<
  typeof computeStockForecast
>[0]["bookings"][number];

export const stockMeasureItem = (
  id: number,
  overrides?: Partial<StockMeasureItem>,
): StockMeasureItem => ({
  heightMm: 100,
  id,
  lengthMm: 200,
  locationId: 1,
  name: `Item ${id}`,
  quantity: 1,
  sku: `SKU-${id}`,
  status: "available",
  trackingMode: "unit",
  weightG: 1000,
  widthMm: 100,
  ...overrides,
});

export const stockKitLink = (
  parentItemId: number,
  accessoryItemId: number,
  overrides?: Partial<StockKitLink>,
): StockKitLink => ({
  accessoryItemId,
  packedInsideParent: false,
  parentItemId,
  quantityRequired: 1,
  requiredInKit: true,
  ...overrides,
});

export const stockCapacityLocation = (
  id: number,
  overrides?: Partial<StockCapacityLocation>,
): StockCapacityLocation => ({
  id,
  innerHeightMm: null,
  innerLengthMm: null,
  innerWidthMm: null,
  maxVolumeCm3: null,
  maxWeightG: null,
  parentId: null,
  ...overrides,
});

export const stockDemandItem = (
  id: number,
  overrides?: Partial<DemandItem>,
): DemandItem => ({
  id,
  name: `Item ${id}`,
  poolId: null,
  quantity: 1,
  sku: `SKU-${id}`,
  status: "available",
  trackingMode: "unit",
  ...overrides,
});

export const stockForecastBooking = (
  id: number,
  overrides?: Partial<StockForecastBooking>,
): StockForecastBooking => ({
  attendeeId: id,
  attendeeName: `Guest ${id}`,
  listingAttendeeId: id,
  listingId: 1,
  listingName: "Listing 1",
  quantity: 1,
  refunded: false,
  window: null,
  ...overrides,
});

export const stockAllocation = (
  listingAttendeeId: number,
  stockItemId: number,
  overrides?: Partial<Pick<AllocationCoreFields, "quantity" | "status">>,
): AllocationCoreFields => ({
  listingAttendeeId,
  quantity: 1,
  status: "reserved",
  stockItemId,
  ...overrides,
});

export const juneDay = (date: number) =>
  parseDateStringOrThrow(`2026-06-${date}`, "test day");

export const juneWindow = (start: number, end: number) => ({
  endDay: juneDay(end),
  startDay: juneDay(start),
});

export const activeInterval = (
  quantity: number,
  window: BookingWindow,
  status: AllocationCreateStatus = "reserved",
): ActiveAllocationInterval => ({ quantity, status, window });

export const JUNE_FRI = juneWindow(12, 13);
export const JUNE_SAT = juneWindow(13, 14);
export const JUNE_SUN = juneWindow(14, 15);
export const JUNE_WEEKEND = juneWindow(13, 15);

export const stockPlanBooking = (
  id: number,
  listingId: number,
  window: NonNullable<BookingWindow> = JUNE_SAT,
  quantity = 1,
): PlanBooking => ({
  ...stockForecastBooking(id, { listingId, quantity, window }),
  window,
});

export const STOCK_CHECK_ITEMS = {
  bulk: stockMeasureItem(2, { quantity: 20, trackingMode: "bulk" }),
  bulkOut: [activeInterval(15, JUNE_FRI, "checked_out")],
  checkedOut: stockMeasureItem(1, { status: "checked_out" }),
  repairUnit: stockMeasureItem(1, { status: "maintenance" }),
  reserved: stockMeasureItem(1, { status: "reserved" }),
  unit: stockMeasureItem(1),
  unitOut: [activeInterval(1, JUNE_SAT, "checked_out")],
} as const;
