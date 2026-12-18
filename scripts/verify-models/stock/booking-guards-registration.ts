import { trailModelFrom } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const model = {
  context: [
    "verification/ModelRules.tla",
    "scripts/verify-models/stock/booking-edits.ts",
    "scripts/verify-models/stock/booking-guards-observed.ts",
    "scripts/verify-models/stock/booking-guards.ts",
    "scripts/verify-models/stock/booking-setup.ts",
    "scripts/verify-models/stock/fixtures.ts",
    "scripts/verify-models/stock/link-model.ts",
    "scripts/verify-models/subscriptions/environment.ts",
    "src/features/admin/attendee-form-dates.ts",
    "src/features/admin/attendee-form-model.ts",
    "src/features/admin/attendee-form-review.ts",
    "src/shared/admin-features.ts",
    "src/shared/booking/span-rules.ts",
    "src/shared/db/admin-features.ts",
    "src/shared/db/attendees/atomic-update.ts",
    "src/shared/db/attendees/booking-review.ts",
    "src/shared/db/attendees/booking-rows.ts",
    "src/shared/db/attendees/booking-slot.ts",
    "src/shared/db/attendees/delete.ts",
    "src/shared/db/guarded-writes.ts",
    "src/shared/db/payment-admit-move.ts",
    "src/shared/db/stock/allocations/guards.ts",
    "src/shared/db/stock/allocations/transitions.ts",
    "src/shared/db/stock/allocations/writes.ts",
    "src/shared/merge/attendee-merge.ts",
    "src/shared/records/listings.ts",
    "src/shared/stock/forecast/listing-schedule.ts",
  ],
  controls: [
    [
      "stale quantity edit accepted after concurrent quantity change on same start",
      "step",
      "dropQuantityComparison",
    ],
    [
      "stale reviewed allocation form accepted after booking changed",
      "step",
      "acceptStaleForm",
    ],
    [
      "listing duration shift accepted while active allocations exist",
      "step",
      "listingEditBypass",
    ],
    [
      "stale attendee date edit clobbering moved end_at",
      "step",
      "staleEditClobber",
    ],
    [
      "attendee delete accepted while active allocation exists",
      "step",
      "activeDeleteBypass",
    ],
    [
      "attendee merge leaving terminal allocation orphaned",
      "step",
      "mergeOrphanAlloc",
    ],
    [
      "new assignment accepted while Warehouse is turned off",
      "step",
      "allowHiddenAssignment",
    ],
    [
      "a validation error advances the hidden quantity",
      "step",
      "advanceReview",
    ],
    [
      "a stale edit changes a replacement in the same slot",
      "step",
      "changeReplacement",
    ],
    ["a start outside the booking guard domain", "initial", "invalidBefore"],
  ],
  module: "StockBookingGuards",
} as const;
/* jscpd:ignore-end */

export const stockBookingGuardsVerification = trailModelFrom(
  async () =>
    (await import("#scripts/verify-models/stock/booking-guards.ts"))
      .stockBookingGuardsModel,
  model,
);
