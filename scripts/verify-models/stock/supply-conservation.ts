/** Pure warehouse projections and approval decisions for the supply model. */

import {
  modelDataFor,
  tlaModule,
  tlaRecords,
} from "#scripts/verify-models/data.ts";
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
} from "#scripts/verify-models/stock/supply-scenarios.ts";
import { requireValue } from "#shared/required-value.ts";

/** Keep the declared scenario order for the controls. */
const SUPPLY_FACTS: readonly SupplyFact[] =
  SUPPLY_SCENARIOS.map(observeScenario);

const moduleFor = (facts: readonly SupplyFact[], fault?: ApprovalFault) =>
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

const approvalControl = (fault: ApprovalFault) =>
  modelDataFor(() => moduleFor(SUPPLY_FACTS, fault));

export const stockSupplyConservationModelData = modelDataFor(() =>
  moduleFor(SUPPLY_FACTS),
);

export const acceptPartialGroup = approvalControl("partial");
export const acceptSurplusUnit = approvalControl("surplus");
export const wrongApprovalRefusalCode = approvalControl("wrongRefusal");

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
