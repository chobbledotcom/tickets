import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
const producer = "scripts/verify-models/stock-supply-conservation.ts";

export const stockSupplyConservation: ModelGuide = {
  badOutcome:
    "A pooled item is counted twice as both direct and pool supply, a forecast hides a shortage that blocks allocation, the Attendee Stock tab disagrees with the forecast on kits or refunds, bin capacity counts checked-out bulk units as still on the shelf, or an undated hold alert disappears.",
  cast: [
    {
      meaning:
        "Usable stock physically present across a pool's members on the forecast day, partitioned between direct item rows and the pool row.",
      term: "physicalUsable",
    },
    {
      meaning:
        "The pool or stock item row checked against both the forecast shortage math and checkNewAllocationForItem.",
      term: "target resource",
    },
    {
      meaning:
        "Physical units and weight remaining on a warehouse shelf after subtracting checked-out bulk allocations while keeping future reservations on hand.",
      term: "on-hand shelf stock",
    },
    {
      meaning:
        "Alerts for undated active allocations that are out of service or on a refunded order, surfaced in undatedAlerts and alertCount.",
      term: "undated alerts",
    },
  ],
  claim:
    "Across every observed warehouse scenario, partitioned supply conserves physical stock, forecast spare supply agrees with the allocation engine, the Attendee Stock tab matches the forecast, shelf capacity reflects physical on-hand bulk units, and undated hold alerts remain counted.",
  limits: [
    "The scenarios test two pooled unit items, one standalone bulk item, and one forecast day.",
    "Facts come from pure production functions rather than SQL locking or HTTP requests.",
  ],
  module: "StockSupplyConservation",
  safety:
    "Item-level and pool-level usable supply never exceed physical usable stock and sum to it whenever the pool is shown. Forecast shortage equals max(0, needed - supply) and spare supply agrees with checkNewAllocationForItem. Attendee Stock tab requirements and credits equal forecast totals. On-hand bulk capacity subtracts checked-out units only. Undated hold problems always raise undated alerts.",
  steps: [
    {
      code: [
        { path: producer, symbol: "stockSupplyConservationModelData" },
        {
          path: "src/shared/stock/demand.ts",
          symbol: "partitionPhysicalSupply",
        },
      ],
      rules: ["NonNegative", "SupplyConserved"],
      title: "Conserve physical supply across direct and pooled demand",
      values: [{ name: "itemSupply + poolSupply", value: "physicalUsable" }],
      what: "Each physical pool member is allocated to direct item rows first and only its remaining capacity enters the pool row, preventing double-counting when one listing links an item directly and another links its pool.",
    },
    {
      code: [
        {
          path: "src/shared/stock/forecast.ts",
          symbol: "computeStockForecast",
        },
        {
          path: "src/shared/stock/allocation-checks.ts",
          symbol: "checkNewAllocationForItem",
        },
      ],
      rules: ["ShortageMatchesEngine"],
      title: "Match forecast spare capacity to the allocation engine",
      what: "Whenever the forecast reports spare usable supply for the target resource on a day, checkNewAllocationForItem accepts another assignment on that day, and when saturated it refuses.",
    },
    {
      code: [
        { path: "src/shared/stock/demand.ts", symbol: "bookingRequirementsOf" },
        {
          path: "src/shared/stock/demand.ts",
          symbol: "creditBookingAllocations",
        },
      ],
      rules: ["TabMatchesForecast"],
      title: "Keep Attendee Stock tab and forecast in lockstep",
      what: "Both surfaces run the same requirement expansion and allocation credit logic, so kit accessories, shared pool credits, and refunded orders always report identical needed and assigned totals.",
    },
    {
      code: [
        {
          path: "src/shared/stock/calculators.ts",
          symbol: "locationCapacities",
        },
        {
          path: "src/shared/stock/forecast.ts",
          symbol: "computeStockForecast",
        },
      ],
      rules: ["BulkShelfConserved", "AlertsAccounted"],
      title: "Track physical shelf stock and undated alerts",
      what: "Location capacity subtracts physically checked-out bulk allocations while keeping future reservations on the shelf. Undated active allocations that are out of service or refunded remain visible in undatedAlerts and alertCount.",
    },
    {
      code: [{ path: producer, symbol: "doubleCountedSupplyData" }],
      rules: [
        "ScenarioHolds",
        "CursorInBounds",
        "Safety",
        "Init",
        "AdvanceCursor",
        "Next",
      ],
      title: "Verify all scenarios and reject four regression controls",
      what: "The checker verifies every scenario fact inductively and proves four controls fail: double-counted pool supply, shelf capacity ignoring bulk check-outs, dropped undated alerts, and a tab/forecast kit mismatch.",
    },
  ],
  title: "Conserve physical stock supply, parity, capacity, and alerts",
};
/* jscpd:ignore-end */
