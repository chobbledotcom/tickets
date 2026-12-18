import {
  modelFrom,
  type VerificationModule,
} from "#scripts/verify-models/spec.ts";
import { stockAllocationsVerification } from "#scripts/verify-models/stock/allocations-registration.ts";
import { stockBookingGuardsVerification } from "#scripts/verify-models/stock/booking-guards-registration.ts";
import { stockExtrasVerification } from "#scripts/verify-models/stock/extras-registration.ts";
import { stockItemVerification } from "#scripts/verify-models/stock/item-registration.ts";
import { stockKitVerification } from "#scripts/verify-models/stock/kit-registration.ts";
import { stockListingVerification } from "#scripts/verify-models/stock/listing-registration.ts";
import { stockLocationVerification } from "#scripts/verify-models/stock/location-registration.ts";

/* jscpd:ignore-start -- static model registry data */
export const STOCK_VERIFICATION_MODULES = [
  { context: [], kind: "helper", module: "StockCommandRules" },
  { context: [], kind: "helper", module: "StockLinkRules" },
  stockAllocationsVerification,
  stockBookingGuardsVerification,
  modelFrom(
    () => import("#scripts/verify-models/stock/supply-conservation.ts"),
    {
      context: [
        "scripts/verify-models/stock/approval.ts",
        "scripts/verify-models/stock/supply-conservation.ts",
        "scripts/verify-models/stock/supply-enumeration.ts",
        "scripts/verify-models/stock/supply-observe.ts",
        "scripts/verify-models/stock/supply-scenarios.ts",
        "src/shared/graph.ts",
        "src/shared/stock/allocations/checks.ts",
        "src/shared/stock/allocations/rules.ts",
        "src/shared/stock/calculators.ts",
        "src/shared/stock/allocations/custody-calendar.ts",
        "src/shared/stock/forecast/demand.ts",
        "src/shared/stock/forecast/pool-credits.ts",
        "src/shared/stock/forecast/compute.ts",
        "src/shared/stock/holds.ts",
        "src/shared/stock/kit-rollup.ts",
        "src/shared/stock/machines.ts",
        "src/shared/stock/plan/approval.ts",
        "src/shared/stock/plan/decision.ts",
        "src/shared/stock/plan/review.ts",
        "src/shared/stock/plan/candidates.ts",
        "src/shared/stock/plan/explain.ts",
        "src/shared/stock/plan/groups.ts",
        "src/shared/stock/plan/result.ts",
        "src/shared/stock/plan/verify.ts",
        "src/shared/stock/plan/search.ts",
      ],
      controls: [
        [
          "a double-counted pooled item across direct and pool supply",
          "initial",
          "doubleCountedSupplyData",
        ],
        [
          "bulk shelf capacity ignoring physically checked-out stock",
          "initial",
          "bulkOnHandIgnoresCheckoutData",
        ],
        [
          "an undated active allocation alert dropped from the total",
          "initial",
          "undatedAlertDroppedData",
        ],
        [
          "Attendee Stock tab omitting kit demand shown in forecast",
          "initial",
          "tabForecastMismatchData",
        ],
        [
          "forecast ignoring an early loan on the intervening day",
          "initial",
          "ignoreEarlyLoanData",
        ],
        [
          "cross-order planner reusing one speaker twice",
          "initial",
          "reuseSpeakerTwiceData",
        ],
        [
          "cross-order planner using four cables instead of five",
          "initial",
          "fourCablesInsteadOfFiveData",
        ],
        [
          "cross-order planner claiming a shortage after the first failed choice",
          "initial",
          "shortageAfterFirstFailedChoiceData",
        ],
        [
          "a plan swaps orders but keeps kit totals",
          "initial",
          "wrongOrderData",
        ],
        [
          "fixed speaker B also serves as an accessory",
          "initial",
          "reuseFixedCreditData",
        ],
        [
          "one cable becomes free on the last hold day",
          "initial",
          "expiredTooSoonData",
        ],
        [
          "a correct deficit names the wrong item",
          "initial",
          "falseResourceData",
        ],
        ["a search limit reports a shortage", "initial", "budgetShortageData"],
        ["approval omits the second order", "initial", "acceptPartialGroup"],
        [
          "approval reserves one surplus speaker",
          "initial",
          "acceptSurplusUnit",
        ],
        [
          "approval misclassifies truncated review as invalid_plan",
          "initial",
          "wrongApprovalRefusalCode",
        ],
        [
          "approval takes a speaker from a hold",
          "initial",
          "acceptHeldSpeaker",
        ],
        ["approval refuses a harmless note", "initial", "rejectNote"],
      ],
      data: "stockSupplyConservationModelData",
      module: "StockSupplyConservation",
    },
  ),
  stockItemVerification,
  stockKitVerification,
  stockListingVerification,
  stockLocationVerification,
  stockExtrasVerification,
] as const satisfies readonly VerificationModule[];
/* jscpd:ignore-end */
