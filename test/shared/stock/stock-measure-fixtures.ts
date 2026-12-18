import type {
  StockCapacityLocation,
  StockKitLink,
  StockMeasureItem,
} from "#shared/stock/calculators.ts";

export const stockCapacityLocation = (
  id: number,
  overrides: Partial<StockCapacityLocation> = {},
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

export const stockMeasureItem = (
  id: number,
  overrides: Partial<StockMeasureItem> = {},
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
  overrides: Partial<StockKitLink> = {},
): StockKitLink => ({
  accessoryItemId,
  packedInsideParent: false,
  parentItemId,
  quantityRequired: 1,
  requiredInKit: true,
  ...overrides,
});
