/** Pure scenario observation and small-domain enumeration for `StockSupplyForecast`. */

import { pick } from "@std/collections/pick";
import { byId, requiredMapValue, sumOf } from "#fp";
import type { TlaFact } from "#scripts/verify-models/data.ts";
import {
  enumeratePlans,
  heldOn,
  pickSignature,
} from "#scripts/verify-models/stock/supply-enumeration.ts";
import {
  BULK_UNIT_WEIGHT_G,
  type ForecastAllocation,
  type ForecastItem,
  SUPPLY_LOCATION,
  SUPPLY_POOL,
  type SupplyScenario,
} from "#scripts/verify-models/stock/supply-scenarios.ts";
import { addDays } from "#shared/dates.ts";
import { requireValue } from "#shared/required-value.ts";
import { checkNewAllocationForItem } from "#shared/stock/allocations/checks.ts";
import {
  windowCoversDay,
  windowsOverlap,
} from "#shared/stock/allocations/rules.ts";
import { locationCapacities } from "#shared/stock/calculators.ts";
import { computeStockForecast } from "#shared/stock/forecast/compute.ts";
import { coverBooking, indexDemand } from "#shared/stock/forecast/demand.ts";
import { claimsByItem } from "#shared/stock/holds.ts";
import type { StockPlanResult } from "#shared/stock/plan/result.ts";

/* jscpd:ignore-start -- static TLA schema fields */
export const supplyFields = {
  alertCount: "Int",
  budgetLimited: "Bool",
  bulkCheckedOutQty: "Int",
  bulkHeld: "Int",
  bulkStoredQty: "Int",
  checkEngine: "Bool",
  checkPlan: "Bool",
  checkTab: "Bool",
  dayAlertCount: "Int",
  engineCanAssign: "Bool",
  enumFeasible: "Bool",
  enumFirst: "Str",
  enumMinShort: "Int",
  enumResource: "Str",
  enumSecond: "Str",
  extraCustodyHeld: "Int",
  forecastAllocated: "Int",
  forecastNeeded: "Int",
  forecastUnassigned: "Int",
  heldPool: "Int",
  itemSupply: "Int",
  onHandQty: "Int",
  onHandWeightG: "Int",
  physicalUsable: "Int",
  planOutcome: "Str",
  poolDemanded: "Bool",
  poolSupply: "Int",
  proposal: "Str",
  proposedCables: "Int",
  proposedSpkA: "Int",
  proposedSpkB: "Int",
  provenResource: "Str",
  provenShort: "Int",
  scenario: "Str",
  shortage: "Int",
  tabAllocated: "Int",
  tabRequired: "Int",
  tabUnassigned: "Int",
  targetAllocated: "Int",
  targetIsBatch: "Bool",
  targetNeeded: "Int",
  targetSupply: "Int",
  undatedAlertCount: "Int",
  undatedBadHold: "Bool",
} as const;
/* jscpd:ignore-end */

export type SupplyFact = TlaFact<typeof supplyFields>;

/** Unit fixtures have no other unusable condition. */
const usable = (item: ForecastItem) => item.status !== "maintenance";

const observedProposal = (result: StockPlanResult | undefined) => {
  switch (result?.kind) {
    case "suggested":
      return pickSignature(result.picks);
    case "short":
    case "incompatible":
    case "not_verified":
    case undefined:
      return "";
  }
};

export const observeScenario = (entry: SupplyScenario): SupplyFact => {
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
    holds: entry.holds,
    ...(entry.nodeBudget === undefined ? {} : { nodeBudget: entry.nodeBudget }),
    pools: [SUPPLY_POOL],
    today: entry.today,
  });
  const day = requireValue(forecast.days[0], "Missing forecast day");
  const itemById = byId(entry.items);
  const bookingById = new Map(
    entry.bookings.map((row) => [row.listingAttendeeId, row]),
  );
  const index = indexDemand(catalogLinks, itemById);
  const allocsByBooking = Map.groupBy(
    entry.allocations,
    (row) => row.listingAttendeeId,
  );
  const dayBookings = entry.bookings.filter((row) =>
    windowCoversDay(row.window, entry.observedDay),
  );
  const tabTotals = dayBookings.reduce(
    (acc, row) => {
      const committed = allocsByBooking.get(row.listingAttendeeId) ?? [];
      const { requirements: expected, allocated: credited } = coverBooking(
        index,
        row,
        committed,
        { kind: "committed" },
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
    item.poolId === SUPPLY_POOL.id && usable(item) ? item.quantity : 0,
  )(entry.items);
  const heldPool = sumOf((item: ForecastItem) =>
    item.poolId === SUPPLY_POOL.id
      ? heldOn(entry, item.id, entry.observedDay)
      : 0,
  )(entry.items);
  const extraCustodyHeld = sumOf((row: ForecastAllocation) => {
    if (row.status !== "checked_out") return 0;
    const item = requiredMapValue(itemById, row.stockItemId);
    if (item.poolId !== SUPPLY_POOL.id || !usable(item)) return 0;
    const { window } = requiredMapValue(bookingById, row.listingAttendeeId);
    const day = entry.observedDay;
    const outside =
      window &&
      day >= entry.today &&
      (day < window.startDay ||
        (window.endDay <= entry.today && day >= window.endDay));
    return outside ? row.quantity : 0;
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
  const intervals = claimsByItem(
    entry.items,
    entry.allocations.map((row) => ({
      ...row,
      window: requiredMapValue(bookingById, row.listingAttendeeId).window,
    })),
    entry.holds,
  );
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
      manualHold:
        item.trackingMode === "unit" &&
        existingActive.some(
          (claim) =>
            claim.manual && windowsOverlap(claim.window, observedWindow),
        ),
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
      new Set([SUPPLY_LOCATION.id]),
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

  const [group] = forecast.planGroups;
  if (entry.checkPlan && forecast.planGroups.length !== 1) {
    throw new Error(`Expected one group in ${entry.name}`);
  }
  const planResult = group?.result;
  const proposedOnDay = (itemId: number): number =>
    planResult?.kind === "suggested"
      ? sumOf((p: (typeof planResult.picks)[number]) =>
          p.stockItemId === itemId &&
          windowCoversDay(
            requiredMapValue(bookingById, p.listingAttendeeId).window,
            entry.observedDay,
          )
            ? p.quantity
            : 0,
        )(planResult.picks)
      : 0;

  return {
    alertCount: forecast.alertCount,
    budgetLimited: entry.nodeBudget !== undefined,
    bulkCheckedOutQty,
    bulkHeld: heldOn(entry, bulkRow.id, entry.observedDay),
    bulkStoredQty: bulkRow.quantity,
    ...enumeratePlans(entry),
    checkEngine: entry.checkEngine,
    checkPlan: entry.checkPlan,
    checkTab: entry.checkTab,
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
    heldPool,
    itemSupply,
    onHandQty: cap.totalQuantity,
    onHandWeightG: cap.weightG.used,
    physicalUsable,
    planOutcome: planResult?.kind ?? "none",
    poolDemanded: poolRow !== undefined,
    poolSupply: poolRow?.usableSupply ?? 0,
    proposal: observedProposal(planResult),
    proposedCables: proposedOnDay(3),
    proposedSpkA: proposedOnDay(1),
    proposedSpkB: proposedOnDay(2),
    provenResource:
      planResult?.kind === "short"
        ? `${planResult.day}:` +
          `${planResult.resourceKind}:${planResult.resourceId}`
        : "",
    provenShort: planResult?.kind === "short" ? planResult.missing : 0,
    scenario: entry.name,
    tabAllocated: tabTotals.allocated,
    tabRequired: tabTotals.required,
    tabUnassigned: tabTotals.unassigned,
    targetIsBatch: entry.targetKind === "item" && entry.targetId === bulkRow.id,
    ...targetMetrics,
    undatedAlertCount: forecast.undatedAlerts.length,
    undatedBadHold: entry.undatedBadHold,
  };
};
