/** Pure warehouse projections and approval decisions for the supply model. */

import { mapValues } from "@std/collections/map-values";
import { tlaModule, tlaRecords } from "#scripts/verify-models/data.ts";
import {
  type ApprovalFault,
  approvalTable,
} from "#scripts/verify-models/stock/approval.ts";
import {
  observeScenario,
  type SupplyFact,
  supplyFields,
} from "#scripts/verify-models/stock/supply-observe.ts";
import {
  BULK_UNIT_WEIGHT_G,
  SUPPLY_SCENARIOS,
  type SupplyScenario,
} from "#scripts/verify-models/stock/supply-scenarios.ts";
import { requireValue } from "#shared/required-value.ts";

/** Keep the declared scenario order for the controls. */
const SUPPLY_FACTS: readonly SupplyFact[] =
  SUPPLY_SCENARIOS.map(observeScenario);

const moduleFor = async (facts: readonly SupplyFact[], fault?: ApprovalFault) =>
  tlaModule("StockSupplyConservationData", [
    `BULK_UNIT_WEIGHT_G == ${BULK_UNIT_WEIGHT_G}`,
    tlaRecords("SupplyFacts", supplyFields, facts),
    await approvalTable(fault),
  ]);

const supplyControl =
  (
    name: string,
    change:
      | Partial<SupplyFact>
      | ((entry: SupplyScenario) => Partial<SupplyFact>),
  ) =>
  () => {
    const index = SUPPLY_SCENARIOS.findIndex((entry) => entry.name === name);
    const target = requireValue(
      SUPPLY_FACTS[index],
      `Missing scenario ${name}`,
    );
    const patch =
      typeof change === "function"
        ? change(
            requireValue(
              SUPPLY_SCENARIOS[index],
              `Missing inventory for ${name}`,
            ),
          )
        : change;
    return moduleFor(SUPPLY_FACTS.with(index, { ...target, ...patch }));
  };

const approvalControl = (fault: ApprovalFault) => () =>
  moduleFor(SUPPLY_FACTS, fault);

export const stockSupplyConservationModelData = () => moduleFor(SUPPLY_FACTS);

export const {
  acceptHeldSpeaker,
  acceptPartialGroup,
  acceptSurplusUnit,
  rejectNote,
  wrongApprovalRefusalCode,
} = mapValues(
  {
    acceptHeldSpeaker: "acceptHeld",
    acceptPartialGroup: "partial",
    acceptSurplusUnit: "surplus",
    rejectNote: "rejectNote",
    wrongApprovalRefusalCode: "wrongRefusal",
  } as const,
  approvalControl,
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

const suggested = (
  proposal: string,
  proposedSpkA: number,
  proposedSpkB: number,
  proposedCables: number,
) => ({
  planOutcome: "suggested",
  proposal,
  proposedCables,
  proposedSpkA,
  proposedSpkB,
  provenResource: "",
  provenShort: 0,
});

/** Control 6 (Slice C): planner reuses Speaker A twice across competing orders. */
export const reuseSpeakerTwiceData = supplyControl(
  "cross_order_five_cables_suggested",
  suggested("1:1:1,1:3:2,2:1:1,2:3:2", 2, 0, 4),
);

/** Control 7 (Slice C): planner pretends four cables satisfy a five-cable pair. */
export const fourCablesInsteadOfFiveData = supplyControl(
  "cross_order_four_cables_short",
  suggested("1:2:1,1:3:2,2:1:1,2:3:2", 1, 1, 4),
);

/** Control 8 (Slice C): planner claims a shortage after only the first failed choice. */
export const shortageAfterFirstFailedChoiceData = supplyControl(
  "cross_order_backtrack_succeeds",
  {
    planOutcome: "short",
    proposal: "",
    proposedCables: 0,
    proposedSpkA: 0,
    proposedSpkB: 0,
    provenResource: "2026-06-13:item:3",
    provenShort: 2,
  },
);

export const wrongOrderData = supplyControl(
  "cross_order_five_cables_suggested",
  { proposal: "1:1:1,1:3:2,2:2:1,2:3:3" },
);

export const reuseFixedCreditData = supplyControl(
  "fixed_b_is_not_an_accessory",
  suggested("1:1:1", 1, 0, 0),
);

/** Omit a hold on its last day in the forecast only. Keep the independent
 * count from the original inventory for the proof. */
export const expiredTooSoonData = supplyControl(
  "held_cables_2026-06-13",
  (entry) => {
    const holds = entry.holds.filter((row) => row.lastDay > entry.observedDay);
    const { shortage, targetSupply } = observeScenario({ ...entry, holds });
    return { shortage, targetSupply };
  },
);

export const falseResourceData = supplyControl(
  "cross_order_four_cables_short",
  {
    provenResource: "2026-06-13:item:2",
  },
);

export const budgetShortageData = supplyControl(
  "cross_order_budget_not_verified",
  {
    provenResource: "2026-06-13:item:3",
    provenShort: 2,
  },
);
