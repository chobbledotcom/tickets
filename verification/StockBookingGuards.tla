----------------------- MODULE StockBookingGuards -----------------------
\* Two-actor concurrency guards between warehouse stock allocations and
\* listing/booking edits, attendee deletes, and attendee merges.
\* Active stock allocations block listing schedule shifts, booking date shifts,
\* attendee deletes, and attendee merges so one unit item can never be forced
\* into overlapping windows or orphaned. Non-date positive quantity edits stay
\* safe without clobbering moved dates, stale date-moving edits fail closed on
\* their pinned end_at, and merging after terminal return repoints allocations
\* cleanly onto the surviving attendee with zero orphans.
EXTENDS Apalache, Integers, ModelRules, StockBookingGuardsData

\* scripts/verify-models/stock-booking-guards.ts supplies GuardFacts by running
\* allocateStockToBooking, transitionStockAllocations, listingRecord.update,
\* applyAttendeeAtomicEdit, buildAttendeeEditBatch (stale snapshot),
\* deleteAttendee, and applyAttendeeMerge against an isolated SQLite database.
\* Observed: the outcome and stored listing duration, attendee-1 booking span
\* and quantity, allocation statuses, allocation owner, and orphan count before
\* and after each command.
\* Assumed: each transaction commits or rolls back atomically; stale edits
\* represent a second actor whose pre-read raced with an intervening commit.
\* The model covers one daily listing, one unit stock item, and two attendees.
\* It does not cover HTTP middleware, email delivery, or payment provider APIs.
VARIABLES
  \* Stored snapshot of listing duration, attendee 1, allocations, and orphans.
  \* @typeAlias: guardState = { a1Exists: Bool, a1Days: Int, a1Qty: Int, a1Alloc: Str, a2Alloc: Str, duration: Int, stalePinned: Bool, allocOwner: Int, orphanAllocs: Int };
  \* @type: $guardState;
  guardState,
  \* Model evidence, not a stored value. One failed check keeps it false.
  \* @type: Bool;
  guardSafe

AllocStates == {"none", "reserved", "checked_out", "returned"}
A2AllocStates == {"none", "reserved"}

GuardStateSpace ==
  [a1Exists : BOOLEAN, a1Days : 0..2, a1Qty : 0..2,
   a1Alloc : AllocStates, a2Alloc : A2AllocStates,
   duration : 1..2, stalePinned : BOOLEAN,
   allocOwner : 0..2, orphanAllocs : 0..1]

\* @type: (Bool, Int, Int, Str, Str, Int, Bool, Int, Int) => $guardState;
GuardSnap(ex, days, qty, a1a, a2a, dur, stale, owner, orphans) ==
  [a1Exists |-> ex, a1Days |-> days, a1Qty |-> qty, a1Alloc |-> a1a,
   a2Alloc |-> a2a, duration |-> dur, stalePinned |-> stale,
   allocOwner |-> owner, orphanAllocs |-> orphans]

\* @type: ($guardFactsFact) => $guardState;
PreGuard(f) ==
  GuardSnap(f.beforeA1Exists, f.beforeA1Days, f.beforeA1Qty, f.beforeA1Alloc,
            f.beforeA2Alloc, f.beforeDuration, f.beforeStalePinned,
            f.beforeAllocOwner, f.beforeOrphanAllocs)

\* @type: ($guardFactsFact) => $guardState;
PostGuard(f) ==
  GuardSnap(f.afterA1Exists, f.afterA1Days, f.afterA1Qty, f.afterA1Alloc,
            f.afterA2Alloc, f.afterDuration, f.afterStalePinned,
            f.afterAllocOwner, f.afterOrphanAllocs)

\* @type: (Str) => Bool;
IsLiveAlloc(st) == st \in {"reserved", "checked_out"}

\* Core booking-stock guard invariants: zero orphan allocations, no forced
\* overlap between Attendee 1's stretched span and Attendee 2's Sunday hold,
\* consistent attendee existence and ownership, and synchronized fixed duration.
\* @type: ($guardState) => Bool;
GuardValid(s) ==
  /\ s \in GuardStateSpace
  /\ s.orphanAllocs = 0
  /\ ~(IsLiveAlloc(s.a1Alloc) /\ s.a2Alloc = "reserved" /\ s.a1Days >= 2)
  /\ (~s.a1Exists => s.a1Days = 0 /\ s.a1Qty = 0 /\ ~IsLiveAlloc(s.a1Alloc))
  /\ (s.a1Exists => s.a1Days = s.duration /\ s.a1Qty >= 1)
  /\ (IsLiveAlloc(s.a1Alloc) => s.a1Exists /\ s.allocOwner = 1)
  /\ (s.a1Alloc = "none" => s.allocOwner = 0)
  /\ (~s.a1Exists /\ s.a1Alloc = "returned" => s.allocOwner = 2)

GuardActions ==
  {"reserveA1", "checkoutA1", "returnA1", "cancelA2",
   "editDuration2", "editA1Date", "editA1QtyUp",
   "captureStaleA1", "staleQtyEdit", "staleDateEdit",
   "deleteA1", "mergeA1IntoA2"}

GuardFactDomain ==
  /\ GuardFactsCount > 0
  /\ \A f \in GuardFacts :
       GuardValid(PreGuard(f)) /\ f.action \in GuardActions

\* @type: ($guardState, Str) => Str;
GuardVerdict(s, act) ==
  CASE act = "reserveA1" ->
         IF s.a1Exists /\ s.a1Alloc = "none" /\ ~(s.a2Alloc = "reserved" /\ s.a1Days >= 2)
         THEN "written" ELSE "refused"
    [] act = "checkoutA1" ->
         IF s.a1Alloc = "reserved" THEN "written" ELSE "refused"
    [] act = "returnA1" ->
         IF s.a1Alloc = "checked_out" THEN "written" ELSE "refused"
    [] act = "cancelA2" ->
         IF s.a2Alloc = "reserved" THEN "written" ELSE "refused"
    [] act = "editDuration2" ->
         IF IsLiveAlloc(s.a1Alloc) \/ s.a2Alloc = "reserved"
         THEN "refused" ELSE "written"
    [] act = "editA1Date" ->
         IF IsLiveAlloc(s.a1Alloc) THEN "stock_allocated" ELSE "written"
    [] act = "editA1QtyUp" ->
         IF s.a1Exists THEN "written" ELSE "refused"
    [] act = "captureStaleA1" ->
         IF s.a1Exists THEN "written" ELSE "refused"
    [] act = "staleQtyEdit" ->
         IF s.a1Exists /\ s.stalePinned THEN "written" ELSE "refused"
    [] act = "staleDateEdit" ->
         IF s.stalePinned /\ s.a1Days /= 1 THEN "stale" ELSE "written"
    [] act = "deleteA1" ->
         IF IsLiveAlloc(s.a1Alloc) THEN "PaymentRowsBusyError" ELSE "written"
    [] act = "mergeA1IntoA2" ->
         IF IsLiveAlloc(s.a1Alloc) THEN "PaymentRowsBusyError" ELSE "written"
    [] OTHER -> "refused"

\* @type: ($guardState, Str, Str) => $guardState;
GuardExpected(s, act, verdict) ==
  IF verdict /= "written" THEN s
  ELSE CASE act = "reserveA1" ->
              [s EXCEPT !.a1Alloc = "reserved", !.allocOwner = 1]
         [] act = "checkoutA1" ->
              [s EXCEPT !.a1Alloc = "checked_out"]
         [] act = "returnA1" ->
              [s EXCEPT !.a1Alloc = "returned"]
         [] act = "cancelA2" ->
              [s EXCEPT !.a2Alloc = "none"]
         [] act = "editDuration2" ->
              [s EXCEPT !.duration = 2, !.a1Days = IF s.a1Exists THEN 2 ELSE 0]
         [] act = "editA1QtyUp" ->
              [s EXCEPT !.a1Qty = 2]
         [] act = "captureStaleA1" ->
              [s EXCEPT !.stalePinned = TRUE]
         [] act = "staleQtyEdit" ->
              [s EXCEPT !.a1Qty = 1]
         [] act = "mergeA1IntoA2" ->
              [s EXCEPT !.a1Exists = FALSE, !.a1Days = 0, !.a1Qty = 0,
                        !.allocOwner = IF s.a1Alloc = "returned" THEN 2 ELSE s.allocOwner]
         [] OTHER -> s

Init ==
  /\ guardState := GuardSnap(TRUE, 1, 1, "none", "reserved", 1, FALSE, 0, 0)
  /\ guardSafe := TRUE

\* @type: ($guardState, $guardFactsFact, $guardState, Bool) => Bool;
GuardStepPasses(before, fact, after, prevSafe) ==
  LET want == GuardVerdict(before, fact.action)
  IN ObservedStepMatches(prevSafe, fact.outcome, want, after, GuardExpected(before, fact.action, want))

ApplyGuardCommand ==
  \E idx \in GuardFactsIndices :
    LET fact == GuardFactsAt(idx)
        post == PostGuard(fact)
    IN /\ guardState = PreGuard(fact)
       /\ guardState' := post
       /\ guardSafe' := GuardStepPasses(guardState, fact, post, guardSafe)

Safety ==
  /\ guardSafe = TRUE
  /\ GuardValid(guardState)
  /\ GuardFactDomain

Next == ApplyGuardCommand \/ UNCHANGED <<guardState, guardSafe>>
=========================================================================
