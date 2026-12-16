import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
const producer = "scripts/verify-models/stock/booking-guards.ts";

export const stockBookingGuards: ModelGuide = {
  badOutcome:
    "A stale quantity edit or stale allocation form clobbers a newer order change, a listing duration edit stretches a booking into an adjacent reservation, an active allocation is orphaned by a delete or line replacement, or a merge drops terminal history.",
  cast: [
    {
      meaning:
        "Attendee 1 holding a Saturday booking on a fixed-duration daily listing alongside Attendee 2's adjacent Sunday tent reservation.",
      term: "Attendee 1",
    },
    {
      meaning:
        "Reviewed booking span and quantity captured before an intervening quantity or duration edit, tested against stale edit and form submits.",
      term: "stale snapshot",
    },
    {
      meaning:
        "The number of stock_allocations whose listing_attendee_id no longer references any live booking row.",
      term: "orphanAllocs",
    },
  ],
  claim:
    "Every booking, reviewed form, listing, line-replacement, delete, and merge guard returns the exact verdict, keeps orphanAllocs at zero, preserves newer quantity and end_at facts against stale writes, replays retries once, and repoints terminal allocations cleanly on merge.",
  limits: [
    "The trail observes one daily listing, one unit item, and two attendees across adjacent Friday, Saturday, and Sunday bookings.",
    "Concurrent stale edits and stale forms are modelled by replaying a pre-read snapshot against the updated database state.",
  ],
  module: "StockBookingGuards",
  safety:
    "orphanAllocs is always zero. Active allocations never overlap on the unit item. While Attendee 1 exists its stored span matches listing duration. Stale quantity, date, and removal edits fail closed on pinned quantity and end_at, stale reviewed forms return order_changed, retries replay once, line replacement clears terminal rows with zero orphans, and merging repoints ownership cleanly to Attendee 2.",
  steps: [
    {
      code: [
        {
          path: "scripts/verify-models/stock/booking-guards-observed.ts",
          symbol: "observeBookingGuards",
        },
      ],
      rules: [
        "AllocStates",
        "A2AllocStates",
        "GuardStateSpace",
        "GuardSnap",
        "PreGuard",
        "PostGuard",
        "GuardActions",
        "GuardFactDomain",
        "Init",
      ],
      title: "Seed two adjacent bookings and separate read, edit, and submit",
      values: [
        { name: "duration, a1Days, a1Qty", value: "1" },
        { name: "a2Alloc", value: "reserved" },
        { name: "orphanAllocs", value: "0" },
      ],
      what: "Attendee 1 holds Saturday and Attendee 2 holds an active tent reservation on Sunday. The observer captures reviewed snapshots, runs intervening edits, and records before/after database facts for every command.",
    },
    {
      code: [
        {
          path: "src/shared/db/stock/allocations/writes.ts",
          symbol: "commitReviewedStockAssignment",
        },
        {
          path: "src/shared/db/stock/allocations/guards.ts",
          symbol: "listingStockEditRefusalTx",
        },
      ],
      rules: [
        "AnyLiveAlloc",
        "CanAssignA1",
        "IsLiveAlloc",
        "SnapshotFresh",
        "GuardValid",
      ],
      title:
        "Refuse stale forms, stale quantity edits, unsafe shifts, and off-state writes",
      what: "After Attendee 1's quantity rises from 1 to 2 on the same start date, both a stale quantity edit and a stale reviewed allocation form fail closed. Fresh review reserves once, an identical retry replays without duplication, active stock blocks schedule shifts, date shifts, deletes, merges, and disabling Warehouse, and turning Warehouse off after stock clears blocks new assignments.",
    },
    {
      code: [
        {
          path: "src/shared/db/attendees/atomic-update.ts",
          symbol: "buildAttendeeEditBatch",
        },
        {
          path: "src/shared/merge/attendee-merge.ts",
          symbol: "applyAttendeeMerge",
        },
        { path: "src/shared/db/attendees/delete.ts", symbol: "deleteAttendee" },
      ],
      rules: ["GuardVerdict", "GuardExpected"],
      title:
        "Pin stale end_at and removals, replace lines cleanly, and repoint merges",
      what: "Once active stock clears, stretching duration to 2 days rejects stale quantity, date, and removal edits. Replacing Attendee 1's slot clears terminal rows with zero orphans, and merging after return repoints ownership onto Attendee 2.",
    },
    {
      code: [{ path: producer, symbol: "stockBookingGuardsModel" }],
      rules: ["GuardStepPasses", "ApplyGuardCommand", "Next", "Safety"],
      title:
        "Verify every step inductively and reject all eight negative controls",
      what: "The checker proves every transition inductively and confirms eight controls fail: dropping the quantity comparison, accepting a stale form, bypassing a listing shift, clobbering a moved end_at, bypassing an active delete, orphaning a merge allocation, allowing a hidden assignment while Warehouse is off, and starting from an invalid state.",
    },
  ],
  title:
    "Protect reviewed edits, forms, line replacements, deletes, and merges",
};
/* jscpd:ignore-end */
