----------------------- MODULE StockBookingGuards -----------------------
\* Two-actor concurrency guards between warehouse stock allocations and
\* listing/booking edits, reviewed forms, line replacements, deletes, merges,
\* and the Warehouse feature switch. Active stock allocations block listing
\* schedule shifts, booking date shifts, attendee deletes, attendee merges, and
\* turning Warehouse off so one unit item can never be forced into overlapping
\* windows or orphaned. Stale quantity, date, and removal edits fail closed on
\* pinned end_at and quantity, reviewed allocation forms refuse drifted orders
\* or a disabled Warehouse, retries replay without duplication, line
\* replacements clear terminal rows with zero orphans, and merges repoint
\* returned allocations onto the surviving attendee.
EXTENDS Apalache, Integers, ModelRules, StockBookingGuardsData

\* scripts/verify-models/stock/booking-guards.ts supplies GuardFacts. It runs
\* commitReviewedStockAssignment, transitionStockAllocations, listingRecord.update,
\* applyAttendeeAtomicEdit, buildAttendeeEditBatch (stale snapshot),
\* deleteAttendee, applyAttendeeMerge, and setAdminFeatureEnabled against an
\* isolated SQLite database.
\* A booking row gives one customer (attendee) a quantity on a dated slot.
\* Alice reviews one tent for Saturday. Bob has a reservation for Sunday.
\* Observed: stored quantities, spans in days, allocation states, owner, orphan
\* count and Warehouse switch. reviewForDisplay supplies the review on a name
\* error. correctName runs reconcileEditLines and applyAttendeeAtomicEdit
\* against SQLite. reviewReplacement runs reconcileEditLines on both fresh and
\* replaced snapshots.
\* Derived: sameRow compares the live ID with the review. sameSlot compares
\* listing, start, parent and package. A new row can occupy the same slot.
\* Assumed: transactions finish in order. The visible quantity stays at one on
\* the name error. A fresh read alone can replace this review with two.
\* This sample covers one fixed daily listing and two attendees. It does not
\* check HTML rendering, concurrent transactions, or eventual progress.
VARIABLES
  \* staleDays and staleQty belong to the review, not the database.
  \* @typeAlias: guardState = { a1Exists: Bool, a1Days: Int, a1Qty: Int, a1Alloc: Str, a2Alloc: Str, duration: Int, staleDays: Int, staleQty: Int, sameRow: Bool, sameSlot: Bool, allocOwner: Int, orphanAllocs: Int, warehouseOn: Bool };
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
   duration : 1..2, staleDays : 0..2, staleQty : 0..2,
   sameRow : BOOLEAN, sameSlot : BOOLEAN,
   allocOwner : 0..2, orphanAllocs : 0..1, warehouseOn : BOOLEAN]

\* @type: (Bool, Int, Int, Str, Str, Int, Int, Int, Bool, Bool, Int, Int, Bool) => $guardState;
GuardSnap(ex, days, qty, a1a, a2a, dur, sDays, sQty, rowMatch, slotMatch, owner, orphans, whOn) ==
  [a1Exists |-> ex, a1Days |-> days, a1Qty |-> qty, a1Alloc |-> a1a,
   a2Alloc |-> a2a, duration |-> dur, staleDays |-> sDays, staleQty |-> sQty,
   sameRow |-> rowMatch, sameSlot |-> slotMatch,
   allocOwner |-> owner, orphanAllocs |-> orphans, warehouseOn |-> whOn]

\* @type: ($guardFactsFact) => $guardState;
PreGuard(f) ==
  GuardSnap(f.beforeA1Exists, f.beforeA1Days, f.beforeA1Qty, f.beforeA1Alloc,
            f.beforeA2Alloc, f.beforeDuration, f.beforeStaleDays,
            f.beforeStaleQty, f.beforeSameRow, f.beforeSameSlot, f.beforeAllocOwner, f.beforeOrphanAllocs,
            f.beforeWarehouseOn)

\* @type: ($guardFactsFact) => $guardState;
PostGuard(f) ==
  GuardSnap(f.afterA1Exists, f.afterA1Days, f.afterA1Qty, f.afterA1Alloc,
            f.afterA2Alloc, f.afterDuration, f.afterStaleDays,
            f.afterStaleQty, f.afterSameRow, f.afterSameSlot, f.afterAllocOwner, f.afterOrphanAllocs,
            f.afterWarehouseOn)

\* @type: (Str) => Bool;
IsLiveAlloc(st) == st \in {"reserved", "checked_out"}

\* @type: ($guardState) => Bool;
AnyLiveAlloc(s) == IsLiveAlloc(s.a1Alloc) \/ s.a2Alloc = "reserved"

\* @type: ($guardState) => Bool;
SnapshotFresh(s) ==
  s.a1Exists /\ s.sameRow /\ s.sameSlot /\ s.staleDays = s.a1Days /\ s.staleQty = s.a1Qty

\* Core booking-stock guard invariants: zero orphan allocations, no forced
\* overlap between Attendee 1's stretched span and Attendee 2's Sunday hold,
\* consistent attendee existence and ownership, synchronized fixed duration,
\* and an off Warehouse holds no active assignments.
\* @type: ($guardState) => Bool;
GuardValid(s) ==
  /\ s \in GuardStateSpace
  /\ s.orphanAllocs = 0
  /\ (~s.warehouseOn => ~AnyLiveAlloc(s))
  /\ ~(IsLiveAlloc(s.a1Alloc) /\ s.a2Alloc = "reserved" /\ s.a1Days >= 2)
  /\ (~s.a1Exists => s.a1Days = 0 /\ s.a1Qty = 0 /\ ~IsLiveAlloc(s.a1Alloc))
  /\ (s.a1Exists => s.a1Days = s.duration /\ s.a1Qty >= 1)
  /\ (IsLiveAlloc(s.a1Alloc) => s.a1Exists /\ s.allocOwner = 1)
  /\ (s.a1Alloc = "none" => s.allocOwner = 0)
  /\ (~s.a1Exists /\ s.a1Alloc = "returned" => s.allocOwner = 2)

GuardActions ==
  {"captureStaleA1", "editA1QtyUp", "staleQtyEdit", "staleReviewedAssign",
   "validationError", "correctName", "replaceSameSlot", "reviewReplacement",
   "reviewedAssign", "retryReviewedAssign", "checkoutA1", "returnA1",
   "cancelA2", "editDuration2", "editA1Date", "staleDateEdit",
   "staleRemoveLine", "replaceA1Line", "deleteA1", "mergeA1IntoA2",
   "disableWarehouse", "enableWarehouse"}

GuardFactDomain ==
  /\ GuardFactsCount > 0
  /\ \A f \in GuardFacts :
       GuardValid(PreGuard(f)) /\ f.action \in GuardActions

\* @type: ($guardState) => Bool;
CanAssignA1(s) ==
  s.a1Alloc = "none" /\ ~(s.a2Alloc = "reserved" /\ s.a1Days >= 2)

\* @type: ($guardState, Str) => Str;
GuardVerdict(s, act) ==
  CASE act = "captureStaleA1" ->
         IF s.a1Exists THEN "written" ELSE "refused"
    [] act = "editA1QtyUp" ->
         IF s.a1Exists THEN "written" ELSE "refused"
    [] act = "validationError" -> "written"
    [] act = "correctName" ->
         IF s.staleQty = 1 /\ s.staleDays = 1 THEN "written"
         ELSE IF SnapshotFresh(s) THEN "written"
         ELSE "conflict"
    [] act = "reviewReplacement" -> IF SnapshotFresh(s) THEN "apply" ELSE "conflict"
    [] act = "staleQtyEdit" ->
         IF SnapshotFresh(s) THEN "written" ELSE "stale"
    [] act = "staleDateEdit" ->
         IF SnapshotFresh(s) THEN "written" ELSE "stale"
    [] act = "staleRemoveLine" ->
         IF SnapshotFresh(s) /\ ~IsLiveAlloc(s.a1Alloc) THEN "written" ELSE "stale"
    [] act = "staleReviewedAssign" ->
         IF ~s.warehouseOn THEN "warehouse_disabled"
         ELSE IF ~SnapshotFresh(s) THEN "order_changed"
         ELSE IF CanAssignA1(s) THEN "written" ELSE "refused"
    [] act = "reviewedAssign" ->
         IF ~s.warehouseOn THEN "warehouse_disabled"
         ELSE IF s.a1Exists /\ CanAssignA1(s) THEN "written" ELSE "refused"
    [] act = "retryReviewedAssign" ->
         IF ~s.warehouseOn THEN "warehouse_disabled"
         ELSE IF s.a1Exists /\ s.a1Alloc /= "none" THEN "replayed" ELSE "refused"
    [] act = "checkoutA1" ->
         IF s.a1Alloc = "reserved" THEN "written" ELSE "refused"
    [] act = "returnA1" ->
         IF s.a1Alloc = "checked_out" THEN "written" ELSE "refused"
    [] act = "cancelA2" ->
         IF s.a2Alloc = "reserved" THEN "written" ELSE "refused"
    [] act = "editDuration2" ->
         IF AnyLiveAlloc(s) THEN "refused" ELSE "written"
    [] act = "editA1Date" ->
         IF IsLiveAlloc(s.a1Alloc) THEN "stock_allocated" ELSE "written"
    [] act \in {"replaceA1Line", "replaceSameSlot"} ->
         IF ~s.a1Exists \/ IsLiveAlloc(s.a1Alloc) THEN "stock_allocated" ELSE "written"
    [] act = "deleteA1" ->
         IF IsLiveAlloc(s.a1Alloc) THEN "PaymentRowsBusyError" ELSE "written"
    [] act = "mergeA1IntoA2" ->
         IF IsLiveAlloc(s.a1Alloc) THEN "PaymentRowsBusyError" ELSE "written"
    [] act = "disableWarehouse" ->
         IF AnyLiveAlloc(s) THEN "refused" ELSE "written"
    [] act = "enableWarehouse" -> "written"
    [] OTHER -> "refused"

\* Only an explicit review can change the hidden facts. In particular, the
\* validation error must leave the review at one while the database holds two.
\* A replacement must break the ID match even if every slot value stays equal.
\* @type: ($guardState, Str, Str) => $guardState;
GuardExpected(s, act, verdict) ==
  IF verdict /= "written" THEN s
  ELSE CASE act = "captureStaleA1" ->
              [s EXCEPT !.staleDays = s.a1Days, !.staleQty = s.a1Qty,
                        !.sameRow = TRUE, !.sameSlot = TRUE]
         [] act = "editA1QtyUp" ->
              [s EXCEPT !.a1Qty = 2]
         [] act = "reviewedAssign" ->
              [s EXCEPT !.a1Alloc = "reserved", !.allocOwner = 1]
         [] act = "checkoutA1" ->
              [s EXCEPT !.a1Alloc = "checked_out"]
         [] act = "returnA1" ->
              [s EXCEPT !.a1Alloc = "returned"]
         [] act = "cancelA2" ->
              [s EXCEPT !.a2Alloc = "none"]
         [] act = "editDuration2" ->
              [s EXCEPT !.duration = 2, !.a1Days = IF s.a1Exists THEN 2 ELSE 0]
         [] act \in {"replaceA1Line", "replaceSameSlot"} ->
              [s EXCEPT !.a1Alloc = "none", !.allocOwner = 0,
                        !.sameRow = FALSE, !.sameSlot = (act = "replaceSameSlot")]
         [] act = "mergeA1IntoA2" ->
              [s EXCEPT !.a1Exists = FALSE, !.a1Days = 0, !.a1Qty = 0,
                        !.sameRow = FALSE, !.sameSlot = FALSE,
                        !.allocOwner = IF s.a1Alloc = "returned" THEN 2 ELSE s.allocOwner]
         [] act = "disableWarehouse" ->
              [s EXCEPT !.warehouseOn = FALSE]
         [] act = "enableWarehouse" ->
              [s EXCEPT !.warehouseOn = TRUE]
         [] OTHER -> s

\* Before Alice opens the form, neither the review nor its matches exist.
Init ==
  /\ guardState := GuardSnap(TRUE, 1, 1, "none", "reserved", 1, 0, 0, FALSE, FALSE, 0, 0, TRUE)
  /\ guardSafe := TRUE

\* @type: ($guardState, $guardFactsFact, $guardState, Bool) => Bool;
GuardStepPasses(before, fact, after, prevSafe) ==
  LET want == GuardVerdict(before, fact.action)
  IN ObservedStepMatches(prevSafe, fact.outcome, want, after, GuardExpected(before, fact.action, want))

\* Choose any fact with this start state. A prime denotes the next value.
ApplyGuardCommand ==
  \E idx \in GuardFactsIndices :
    LET fact == GuardFactsAt(idx)
        post == PostGuard(fact)
    IN /\ guardState = PreGuard(fact)
       /\ guardState' := post
       /\ guardSafe' := GuardStepPasses(guardState, fact, post, guardSafe)

\* Check the start and each step from any safe state. Each fact must have
\* a valid start. A step can take a command or keep all values unchanged.
Safety ==
  /\ guardSafe = TRUE
  /\ GuardValid(guardState)
  /\ GuardFactDomain

Next == ApplyGuardCommand \/ UNCHANGED <<guardState, guardSafe>>
=========================================================================
