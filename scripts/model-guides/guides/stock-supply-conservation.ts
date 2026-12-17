import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
const producer = "scripts/verify-models/stock/supply-conservation.ts";

export const stockSupplyConservation: ModelGuide = {
  badOutcome:
    "A pooled item is counted twice as both direct and pool supply, a forecast hides a shortage that blocks allocation, a pure plan approval accepts an incomplete or surplus group or reports the wrong refusal code, the Attendee Stock tab disagrees with the forecast on kits or refunds, bin capacity counts checked-out bulk units as still on the shelf, or an undated hold alert disappears.",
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
    "Across every observed warehouse scenario and pure approval request, partitioned supply conserves physical stock, forecast spare supply agrees with the allocation engine, cross-order kit proposals and proven shortages match independent enumeration, pure plan approval reserves the whole group or returns the exact refusal code, the Attendee Stock tab matches the forecast, shelf capacity reflects physical on-hand bulk units, and undated hold alerts remain counted.",
  limits: [
    "The scenarios test two pooled unit items, scarce shared bulk accessories, and adjacent days with independent site today.",
    "Facts come from pure production functions rather than SQL locking, SQL approval commits, or HTTP requests.",
  ],
  module: "StockSupplyConservation",
  safety:
    "Item-level and pool-level usable supply never exceed physical usable stock minus extra early or overdue custody covering that day, and sum to it whenever the pool is shown. Forecast shortage equals max(0, needed - supply) and spare supply agrees with checkNewAllocationForItem. Cross-order proposals respect per-item capacity and exact kit arithmetic, proven shortages match independent enumeration, and a search budget stop proves neither. Pure plan approval accepts only a complete group with exact picks and distinguishes plan_changed from invalid_plan. Attendee Stock tab totals match forecast on single-order views. On-hand bulk capacity subtracts checked-out units only. Undated hold problems always raise undated alerts.",
  steps: [
    {
      code: [
        { path: producer, symbol: "stockSupplyConservationModelData" },
        {
          path: "src/shared/stock/forecast/demand.ts",
          symbol: "partitionPhysicalSupply",
        },
        {
          path: "src/shared/stock/holds.ts",
          symbol: "claimsByItem",
        },
      ],
      rules: ["NonNegative", "AvailablePhysical", "SupplyConserved"],
      title: "Conserve physical supply across direct, pooled, and custody days",
      values: [
        {
          name: "itemSupply + poolSupply",
          value: "max(0, physicalUsable - extraCustodyHeld - heldPool)",
        },
      ],
      what: "Subtract early and overdue loans outside their hire dates. Subtract each hold only from its first day through its last day. Give each unit to at most one resource.",
    },
    {
      code: [
        {
          path: "src/shared/stock/forecast/compute.ts",
          symbol: "computeStockForecast",
        },
        {
          path: "src/shared/stock/allocations/checks.ts",
          symbol: "checkNewAllocationForItem",
        },
      ],
      rules: ["ShortageMatchesEngine"],
      title: "Match forecast spare capacity to the allocation engine",
      what: "Whenever the forecast reports spare usable supply for the target resource on a day, checkNewAllocationForItem accepts another assignment on that day, and when saturated it refuses.",
    },
    {
      code: [
        {
          path: "src/shared/stock/forecast/demand.ts",
          symbol: "indexDemand",
        },
        {
          path: "src/shared/stock/forecast/demand.ts",
          symbol: "coverBooking",
        },
      ],
      rules: ["TabMatchesForecast"],
      title: "Keep Attendee Stock tab and forecast in lockstep",
      what: "Compare committed requirements and credits on the order with the forecast. A refund adds no new demand. A hold adds no order credit.",
    },
    {
      code: [
        {
          path: "src/shared/stock/calculators.ts",
          symbol: "locationCapacities",
        },
        {
          path: "src/shared/stock/forecast/compute.ts",
          symbol: "computeStockForecast",
        },
      ],
      rules: ["BulkShelfConserved", "AlertsAccounted"],
      title: "Track physical shelf stock and undated alerts",
      what: "Five cables stay on the shelf. Two holds leave two cables free on Saturday, three on Sunday and five on Monday. Only a checkout removes weight. Undated alerts still count.",
    },
    {
      code: [
        {
          path: "src/shared/stock/plan/search.ts",
          symbol: "planForecastGroups",
        },
        { path: "src/shared/stock/plan/verify.ts", symbol: "verifyGroupPlan" },
        {
          path: "scripts/verify-models/stock/supply-enumeration.ts",
          symbol: "enumeratePlans",
        },
      ],
      rules: ["PlanMatchesEnumeration"],
      title: "Match cross-order plans and proven shortages to enumeration",
      what: "Try both speakers for the last pool place. Compare each line, item and quantity with a complete feasible choice. Count a fixed speaker once, even if the new kit needs it too. A shortage must name the correct day, item and quantity. A search limit proves neither a shortage nor a solution.",
    },
    {
      code: [
        {
          path: "src/shared/stock/plan/approval.ts",
          symbol: "decidePlanApproval",
        },
        {
          path: "scripts/verify-models/stock/approval.ts",
          symbol: "approvalTable",
        },
        { path: producer, symbol: "approvalControl" },
      ],
      rules: ["ExpectedApprovalOutcome", "CompleteApproval"],
      title:
        "Reserve exactly one speaker per order or return the right refusal",
      what: "The decision accepts a note or a new day if the same choices still fit. A hold on the selected speaker requires a new review. An incomplete request gives invalid_plan. A change to the connected orders gives plan_changed. StockAllocations checks the database write.",
    },
    {
      code: [
        { path: producer, symbol: "doubleCountedSupplyData" },
        { path: producer, symbol: "ignoreEarlyLoanData" },
        { path: producer, symbol: "reuseSpeakerTwiceData" },
        { path: producer, symbol: "fourCablesInsteadOfFiveData" },
        { path: producer, symbol: "shortageAfterFirstFailedChoiceData" },
        { path: producer, symbol: "reuseFixedCreditData" },
        { path: producer, symbol: "expiredTooSoonData" },
      ],
      rules: [
        "ScenarioHolds",
        "CursorInBounds",
        "Safety",
        "Init",
        "AdvanceCursor",
        "Next",
      ],
      title: "Check the supply scenarios and approval decisions",
      what: "One control omits a hold on its last day before it runs the forecast. Another submits the unchanged inventory for approval after staff hold a speaker. The rules must reject both results. Other controls change kit counts, custody, alerts, shortages or approval scope.",
    },
  ],
  title: "Conserve physical stock supply, parity, capacity, and alerts",
};
/* jscpd:ignore-end */
