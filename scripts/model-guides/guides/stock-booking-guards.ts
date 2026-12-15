import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
const producer = "scripts/verify-models/stock-booking-guards.ts";

export const stockBookingGuards: ModelGuide = {
  badOutcome:
    "A listing duration edit stretches a booking into an adjacent tent reservation, a stale attendee edit clobbers a moved booking end_at, an active allocation is orphaned by a delete, or a merge drops terminal allocation history.",
  cast: [
    {
      meaning:
        "Attendee 1 holding a Saturday booking on a fixed-duration daily listing alongside Attendee 2's adjacent Sunday tent reservation.",
      term: "Attendee 1",
    },
    {
      meaning:
        "An older attendee-edit read captured before a concurrent listing duration change, used to test the end_at optimistic pin.",
      term: "stale snapshot",
    },
    {
      meaning:
        "The number of stock_allocations whose listing_attendee_id no longer references any live booking row.",
      term: "orphanAllocs",
    },
  ],
  claim:
    "Every booking, listing, delete, and merge guard returns the exact verdict, keeps orphanAllocs at zero, prevents overlapping unit windows, preserves moved end_at across stale edits, and repoints terminal allocations cleanly on merge.",
  limits: [
    "The trail observes one daily listing, one unit item, and two attendees on adjacent Saturday and Sunday bookings.",
    "Concurrent stale edits are modelled by replaying a pre-read snapshot against the updated database state.",
  ],
  module: "StockBookingGuards",
  safety:
    "orphanAllocs is always zero. Active allocations never overlap on the unit item. While Attendee 1 exists its stored span matches listing duration. Active allocations block listing duration shifts, booking date shifts, deletes, and merges. Stale date edits fail closed on their pinned end_at. Merging after terminal return repoints ownership cleanly to Attendee 2.",
  steps: [
    {
      code: [
        {
          path: "scripts/verify-models/stock-booking-guards-observed.ts",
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
      title: "Seed two adjacent bookings on one fixed-duration daily listing",
      values: [
        { name: "duration, a1Days", value: "1" },
        { name: "a2Alloc", value: "reserved" },
        { name: "orphanAllocs", value: "0" },
      ],
      what: "Attendee 1 holds Saturday and Attendee 2 holds an active tent reservation on Sunday. The observer runs real production transactions and snapshots the database before and after every command.",
    },
    {
      code: [
        { path: "src/shared/records/listings.ts", symbol: "listingRecord" },
        {
          path: "src/shared/db/stock/allocation-guards.ts",
          symbol: "listingStockEditRefusalTx",
        },
      ],
      rules: ["IsLiveAlloc", "GuardValid"],
      title:
        "Refuse schedule shifts, deletes, and merges while stock is active",
      what: "While Attendee 1 holds an active reservation, stretching listing duration to 2 days, shifting Attendee 1's date, deleting Attendee 1, and merging Attendee 1 into Attendee 2 are all refused inside their transactions, while a non-date positive quantity edit succeeds safely.",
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
        {
          path: "src/shared/db/payment-admit-move.ts",
          symbol: "assertRowsFreeToMove",
        },
      ],
      rules: ["GuardVerdict", "GuardExpected"],
      title:
        "Recompute ranges atomically, pin stale end_at, and repoint merges",
      what: "Once active allocations clear, listingRecord.update updates duration and recomputes booking ranges in one transaction. A stale non-date edit preserves the moved end_at, a stale date-moving edit fails closed on its pinned end_at, and merging repoints the terminal allocation onto Attendee 2 with zero orphans.",
    },
    {
      code: [{ path: producer, symbol: "stockBookingGuardsModel" }],
      rules: ["GuardStepPasses", "ApplyGuardCommand", "Next", "Safety"],
      title:
        "Verify every step inductively and reject all five negative controls",
      what: "The checker proves every transition inductively and confirms five controls fail: a bypassed listing duration shift, a clobbering stale edit, an active delete bypass, an orphaned merge allocation, and an invalid start state.",
    },
  ],
  title:
    "Protect active stock across listing edits, stale edits, deletes, and merges",
};
/* jscpd:ignore-end */
