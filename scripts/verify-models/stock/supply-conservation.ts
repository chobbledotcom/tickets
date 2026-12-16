/** Pure warehouse projections and approval decisions for the supply model. */

import { pick } from "@std/collections/pick";
import { byId, requiredMapValue, sumOf } from "#fp";
import {
  modelDataFor,
  type TlaFact,
  tlaModule,
  tlaRecords,
} from "#scripts/verify-models/data.ts";
import { approvalTable } from "#scripts/verify-models/stock/approval.ts";
import {
  BULK_UNIT_WEIGHT_G,
  type ForecastAllocation,
  type ForecastItem,
  SUPPLY_LOCATION,
  SUPPLY_POOL,
  SUPPLY_SCENARIOS,
  type SupplyScenario,
} from "#scripts/verify-models/stock/supply-scenarios.ts";
import { addDays } from "#shared/dates.ts";
import { requireValue } from "#shared/required-value.ts";
import { checkNewAllocationForItem } from "#shared/stock/allocations/checks.ts";
import { extraCustodyCoversDay } from "#shared/stock/allocations/custody-calendar.ts";
import {
  type ActiveAllocationInterval,
  manualReservationOf,
  windowCoversDay,
} from "#shared/stock/allocations/rules.ts";
import { locationCapacities } from "#shared/stock/calculators.ts";
import { computeStockForecast } from "#shared/stock/forecast/compute.ts";
import {
  bookingRequirementsOf,
  creditableAllocationOf,
  creditBookingAllocations,
} from "#shared/stock/forecast/demand.ts";
import { isStockItemUsable } from "#shared/stock/machines.ts";

/* jscpd:ignore-start -- static TLA schema fields */
const supplyFields = {
  alertCount: "Int",
  budgetLimited: "Bool",
  bulkCheckedOutQty: "Int",
  bulkStoredQty: "Int",
  cableCap: "Int",
  cablesPerA: "Int",
  cablesPerB: "Int",
  checkEngine: "Bool",
  checkPlan: "Bool",
  checkTab: "Bool",
  dayAlertCount: "Int",
  engineCanAssign: "Bool",
  enumFeasible: "Bool",
  enumMinShort: "Int",
  extraCustodyHeld: "Int",
  forecastAllocated: "Int",
  forecastNeeded: "Int",
  forecastUnassigned: "Int",
  hasExtraHold: "Bool",
  itemSupply: "Int",
  onHandQty: "Int",
  onHandWeightG: "Int",
  physicalUsable: "Int",
  planOutcome: "Str",
  poolDemanded: "Bool",
  poolSupply: "Int",
  proposedCables: "Int",
  proposedSpkA: "Int",
  proposedSpkB: "Int",
  provenShort: "Int",
  shortage: "Int",
  speakersNeeded: "Int",
  spkACap: "Int",
  spkBCap: "Int",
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

/** Independent small-domain enumerator over speaker pool choices `{1, 2}`
 *  on `entry.observedDay` to challenge the production cross-order planner. */
const enumerateSmallDomain = (
  entry: SupplyScenario,
  itemById: ReadonlyMap<number, ForecastItem>,
): {
  readonly cableCap: number;
  readonly cablesPerA: number;
  readonly cablesPerB: number;
  readonly enumFeasible: boolean;
  readonly enumMinShort: number;
  readonly speakersNeeded: number;
  readonly spkACap: number;
  readonly spkBCap: number;
} => {
  const usableQty = (id: number) => {
    const item = itemById.get(id);
    return item && isStockItemUsable(item) ? item.quantity : 0;
  };
  const spkACap = usableQty(1);
  const spkBCap = usableQty(2);
  const cableCap = usableQty(3);
  const cablesFor = (parentId: number, accId = 3) =>
    entry.kitLinks.find(
      (k) =>
        k.parentItemId === parentId &&
        k.accessoryItemId === accId &&
        k.requiredInKit,
    )?.quantityRequired ?? 0;
  const cablesPerA = cablesFor(1);
  const cablesPerB = cablesFor(2);
  const active = entry.bookings.filter(
    (b) => !b.refunded && windowCoversDay(b.window, entry.observedDay),
  );
  const directA = active.filter((b) =>
    entry.itemLinks.some(
      (l) => l.listingId === b.listingId && l.stockItemId === 1,
    ),
  ).length;
  const poolOrders = active.filter((b) =>
    entry.poolLinks.some(
      (l) => l.listingId === b.listingId && l.poolId === SUPPLY_POOL.id,
    ),
  ).length;
  const speakersNeeded = directA + poolOrders;
  if (!entry.checkPlan) {
    return {
      cableCap,
      cablesPerA,
      cablesPerB,
      enumFeasible: false,
      enumMinShort: 0,
      speakersNeeded,
      spkACap,
      spkBCap,
    };
  }
  const bulkIds = entry.items
    .filter((i) => i.trackingMode === "bulk")
    .map((i) => i.id);
  const validChoices = Array.from({ length: poolOrders + 1 }, (_, pickA) => ({
    a: directA + pickA,
    b: poolOrders - pickA,
  })).filter(({ a, b }) => a <= spkACap && b <= spkBCap);
  const branchShortages = validChoices.map(
    ({ a, b }) =>
      new Map(
        bulkIds.flatMap((accId) => {
          const cap = requiredMapValue(itemById, accId).quantity;
          const need = a * cablesFor(1, accId) + b * cablesFor(2, accId);
          return need > cap ? [[accId, need - cap] as const] : [];
        }),
      ),
  );
  const enumFeasible = branchShortages.some((s) => s.size === 0);
  const sharedShort =
    enumFeasible || branchShortages.length === 0
      ? 0
      : (bulkIds
          .map((accId) =>
            Math.min(...branchShortages.map((s) => s.get(accId) ?? 0)),
          )
          .find((shared) => shared > 0) ?? 0);
  return {
    cableCap,
    cablesPerA,
    cablesPerB,
    enumFeasible,
    enumMinShort: sharedShort,
    speakersNeeded,
    spkACap,
    spkBCap,
  };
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
    days: [entry.observedDay],
    ...(entry.nodeBudget === undefined ? {} : { nodeBudget: entry.nodeBudget }),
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
      const committed = allocsByBooking.get(row.listingAttendeeId) ?? [];
      const expected = requirementsFor({
        ...row,
        committedAllocations: committed,
      });
      const credited = creditBookingAllocations(
        expected,
        committed.flatMap((a) =>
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

  const enumFacts = enumerateSmallDomain(entry, itemById);
  const group = forecast.planGroups[0];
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
    bulkStoredQty: bulkRow.quantity,
    ...enumFacts,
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
    hasExtraHold: entry.hasExtraHold,
    itemSupply,
    onHandQty: cap.totalQuantity,
    onHandWeightG: cap.weightG.used,
    physicalUsable,
    planOutcome: planResult?.kind ?? "none",
    poolDemanded: poolRow !== undefined,
    poolSupply: poolRow?.usableSupply ?? 0,
    proposedCables: proposedOnDay(3),
    proposedSpkA: proposedOnDay(1),
    proposedSpkB: proposedOnDay(2),
    provenShort: planResult?.kind === "short" ? planResult.missing : 0,
    tabAllocated: tabTotals.allocated,
    tabRequired: tabTotals.required,
    tabUnassigned: tabTotals.unassigned,
    ...targetMetrics,
    undatedAlertCount: forecast.undatedAlerts.length,
    undatedBadHold: entry.undatedBadHold,
  };
};

/** Keep the declared scenario order for the controls. */
const SUPPLY_FACTS: readonly SupplyFact[] =
  SUPPLY_SCENARIOS.map(observeScenario);

const moduleFor = (
  facts: readonly SupplyFact[],
  fault?: "partial" | "surplus",
) =>
  tlaModule("StockSupplyConservationData", [
    `BULK_UNIT_WEIGHT_G == ${BULK_UNIT_WEIGHT_G}`,
    tlaRecords("SupplyFacts", supplyFields, facts),
    approvalTable(fault),
  ]);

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

export const acceptPartialGroup = modelDataFor(() =>
  moduleFor(SUPPLY_FACTS, "partial"),
);
export const acceptSurplusUnit = modelDataFor(() =>
  moduleFor(SUPPLY_FACTS, "surplus"),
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

/** Control 6 (Slice C): planner reuses Speaker A twice across competing orders. */
export const reuseSpeakerTwiceData = supplyControl(
  "cross_order_five_cables_suggested",
  { proposedCables: 4, proposedSpkA: 2, proposedSpkB: 0 },
);

/** Control 7 (Slice C): planner pretends four cables satisfy a five-cable pair. */
export const fourCablesInsteadOfFiveData = supplyControl(
  "cross_order_four_cables_short",
  {
    planOutcome: "suggested",
    proposedCables: 4,
    proposedSpkA: 1,
    proposedSpkB: 1,
    provenShort: 0,
  },
);

/** Control 8 (Slice C): planner claims a shortage after only the first failed choice. */
export const shortageAfterFirstFailedChoiceData = supplyControl(
  "cross_order_backtrack_succeeds",
  {
    planOutcome: "short",
    proposedCables: 0,
    proposedSpkA: 0,
    proposedSpkB: 0,
    provenShort: 2,
  },
);
