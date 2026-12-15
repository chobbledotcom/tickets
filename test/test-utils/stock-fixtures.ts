import type { AllocationCoreFields } from "#shared/stock/allocations.ts";
import type {
  StockCapacityLocation,
  StockKitLink,
  StockMeasureItem,
} from "#shared/stock/calculators.ts";
import type { DemandItem } from "#shared/stock/demand.ts";
import type { computeStockForecast } from "#shared/stock/forecast.ts";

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
