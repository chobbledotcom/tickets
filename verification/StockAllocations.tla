---------------------------- MODULE StockAllocations ----------------------------
\* Stock allocations assign warehouse items to dated customer order lines.
\* One single item can be reserved for non-overlapping days (Saturday and
\* Sunday), but never for overlapping days and never physically checked out
\* twice at once. Marking a batch item lost lowers its stored quantity.
EXTENDS Apalache, Integers, ModelRules, StockAllocationsData

\* stockAllocationsModel in scripts/verify-models/stock-allocations.ts supplies
\* AllocFacts. It runs allocateStockToBooking, transitionStockAllocations, and
\* transitionStockItem against a real database with one unit item, one bulk
\* item of quantity two, and three dated order slots: slot 1 (Saturday),
\* slot 2 (Saturday to Sunday), and slot 3 (Sunday).
\* Observed: the outcome and the stored item and slot states before and after
\* each command. The expected result below uses no production guard.
\* Assumed: each transaction finishes before the next command starts.
\* The model covers one unit item, one bulk item, quantity one per allocation,
\* and three fixed date slots. It does not check kits, HTTP responses, stale
\* revisions, database locks, or eventual progress.
VARIABLES
  \* Unit item warehouse status.
  \* @type: Str;
  unitStatus,
  \* Unit item active allocation status on slot 1 (Saturday).
  \* @type: Str;
  u1,
  \* Unit item active allocation status on slot 2 (Saturday to Sunday).
  \* @type: Str;
  u2,
  \* Unit item active allocation status on slot 3 (Sunday).
  \* @type: Str;
  u3,
  \* Bulk item stored quantity (starts at 2, drops on markLost).
  \* @type: Int;
  bulkQty,
  \* Bulk item active allocation status on slot 1 (Saturday).
  \* @type: Str;
  b1,
  \* Bulk item active allocation status on slot 2 (Saturday to Sunday).
  \* @type: Str;
  b2,
  \* Bulk item active allocation status on slot 3 (Sunday).
  \* @type: Str;
  b3,
  \* Model evidence, not a stored value. One failed check keeps it false.
  \* @type: Bool;
  safeSoFar

UnitStatuses == {"available", "reserved", "checked_out", "maintenance", "missing"}
SlotStates == {"none", "reserved", "checked_out"}
Slots == {1, 2, 3}
Items == {1, 2}

\* @typeAlias: allocState = { us: Str, u1: Str, u2: Str, u3: Str, bq: Int, b1: Str, b2: Str, b3: Str };
\* @type: (Str, Str, Str, Str, Int, Str, Str, Str) => $allocState;
Snapshot(us, s1, s2, s3, bq, k1, k2, k3) ==
  [us |-> us, u1 |-> s1, u2 |-> s2, u3 |-> s3, bq |-> bq, b1 |-> k1, b2 |-> k2, b3 |-> k3]

\* @type: ($allocFactsFact) => $allocState;
Before(f) == Snapshot(f.beforeUnitStatus, f.beforeU1, f.beforeU2, f.beforeU3,
                      f.beforeBulkQty, f.beforeB1, f.beforeB2, f.beforeB3)
\* @type: ($allocFactsFact) => $allocState;
After(f) == Snapshot(f.afterUnitStatus, f.afterU1, f.afterU2, f.afterU3,
                     f.afterBulkQty, f.afterB1, f.afterB2, f.afterB3)
Current == Snapshot(unitStatus, u1, u2, u3, bulkQty, b1, b2, b3)

\* @type: (Str) => Bool;
IsActive(st) == st /= "none"

\* @type: (Bool) => Int;
OneIf(cond) == IF cond THEN 1 ELSE 0

\* @type: (Str) => Int;
CountReserved(st) == OneIf(st = "reserved")

\* @type: (Str) => Int;
CountOut(st) == OneIf(st = "checked_out")

\* @type: (Str) => Int;
CountActive(st) == OneIf(IsActive(st))

\* @type: ($allocState, Int) => Str;
UnitSlot(s, slot) == IF slot = 1 THEN s.u1 ELSE IF slot = 2 THEN s.u2 ELSE s.u3

\* @type: ($allocState, Int) => Str;
BulkSlot(s, slot) == IF slot = 1 THEN s.b1 ELSE IF slot = 2 THEN s.b2 ELSE s.b3

\* @type: ($allocState) => Int;
UnitReserved(s) == CountReserved(s.u1) + CountReserved(s.u2) + CountReserved(s.u3)

\* @type: ($allocState) => Int;
UnitOut(s) == CountOut(s.u1) + CountOut(s.u2) + CountOut(s.u3)

\* @type: ($allocState) => Int;
BulkOut(s) == CountOut(s.b1) + CountOut(s.b2) + CountOut(s.b3)

\* Slot 1 (Sat) overlaps slot 2 (Sat-Sun). Slot 3 (Sun) overlaps slot 2.
\* Slots 1 and 3 are adjacent and do not overlap.
\* @type: (Int, Int) => Bool;
Overlaps(a, b) == a = b \/ a = 2 \/ b = 2

\* Peak active bulk count on any day covered by `slot`.
\* @type: ($allocState, Int) => Int;
BulkPeakFor(s, slot) ==
  LET sat == CountActive(s.b1) + CountActive(s.b2)
      sun == CountActive(s.b2) + CountActive(s.b3)
  IN IF slot = 1 THEN sat
     ELSE IF slot = 3 THEN sun
     ELSE IF sat >= sun THEN sat ELSE sun

\* Core warehouse invariants: no overlapping active unit allocations, at most
\* one physical check-out on the unit, synchronised unit status, and bulk
\* checked-out count bounded by stored bulk quantity.
\* @type: ($allocState) => Bool;
ValidAllocations(s) ==
  /\ s.us \in UnitStatuses /\ s.bq \in 0..2
  /\ s.u1 \in SlotStates /\ s.u2 \in SlotStates /\ s.u3 \in SlotStates
  /\ s.b1 \in SlotStates /\ s.b2 \in SlotStates /\ s.b3 \in SlotStates
  /\ ~(IsActive(s.u1) /\ IsActive(s.u2))
  /\ ~(IsActive(s.u2) /\ IsActive(s.u3))
  /\ UnitOut(s) <= 1
  /\ (UnitOut(s) = 1 <=> s.us = "checked_out")
  /\ (s.us = "available" => UnitOut(s) = 0 /\ UnitReserved(s) = 0)
  /\ BulkOut(s) <= s.bq

\* @type: ($allocFactsFact) => Bool;
CommandInScope(f) ==
  CASE f.action \in {"reserve", "checkoutNow", "checkOut", "returnAlloc", "cancelAlloc", "markLost"} ->
         f.item \in Items /\ f.slot \in Slots
    [] f.action \in {"startMaint", "finishMaint"} ->
         f.item = 1 /\ f.slot = 0
    [] OTHER -> FALSE

FactDomain ==
  /\ AllocFactsCount > 0
  /\ \A f \in AllocFacts :
       ValidAllocations(Before(f)) /\ CommandInScope(f)

\* @type: ($allocState, Int) => Bool;
UnitHasOverlap(s, slot) ==
  \E other \in Slots : Overlaps(slot, other) /\ IsActive(UnitSlot(s, other))

\* @type: ($allocState, Int) => Str;
UnitOverlapVerdict(s, slot) ==
  IF UnitHasOverlap(s, slot) THEN "date_conflict" ELSE "written"

\* @type: (Str, Str) => Str;
TerminalVerdict(cur, action) ==
  CASE action \in {"returnAlloc", "markLost"} ->
         IF cur = "checked_out" THEN "written" ELSE "refused"
    [] action = "cancelAlloc" ->
         IF cur = "reserved" THEN "written" ELSE "refused"
    [] OTHER -> "refused"

\* @type: ($allocState, Int, Bool) => Str;
BulkCapacityVerdict(s, slot, needCheckout) ==
  IF (needCheckout /\ BulkOut(s) + 1 > s.bq) \/ BulkPeakFor(s, slot) + 1 > s.bq
  THEN "insufficient_quantity"
  ELSE "written"

\* @type: ($allocState, $allocFactsFact) => Str;
UnitVerdict(s, f) ==
  LET cur == UnitSlot(s, f.slot)
  IN CASE f.action = "reserve" ->
            IF s.us \notin {"available", "reserved", "checked_out"} THEN "item_unavailable"
            ELSE UnitOverlapVerdict(s, f.slot)
       [] f.action = "checkoutNow" ->
            IF s.us \notin {"available", "reserved"} THEN "item_unavailable"
            ELSE IF UnitOut(s) >= 1 THEN "item_checked_out"
            ELSE UnitOverlapVerdict(s, f.slot)
       [] f.action = "checkOut" ->
            IF cur /= "reserved" THEN "refused"
            ELSE IF s.us = "checked_out" \/ UnitOut(s) >= 1 THEN "item_checked_out"
            ELSE IF s.us \notin {"available", "reserved"} THEN "item_unavailable"
            ELSE "written"
       [] f.action = "startMaint" ->
            IF UnitOut(s) > 0 THEN "has_active_allocations"
            ELSE IF s.us \in {"available", "reserved"} THEN "written"
            ELSE "refused"
       [] f.action = "finishMaint" ->
            IF s.us = "maintenance" THEN "written" ELSE "refused"
       [] OTHER -> TerminalVerdict(cur, f.action)

\* @type: ($allocState, $allocFactsFact) => Str;
BulkVerdict(s, f) ==
  LET cur == BulkSlot(s, f.slot)
  IN CASE f.action = "reserve" -> BulkCapacityVerdict(s, f.slot, FALSE)
       [] f.action = "checkoutNow" -> BulkCapacityVerdict(s, f.slot, TRUE)
       [] f.action = "checkOut" ->
            IF cur /= "reserved" THEN "refused"
            ELSE IF BulkOut(s) + 1 > s.bq THEN "insufficient_quantity"
            ELSE "written"
       [] OTHER -> TerminalVerdict(cur, f.action)

\* @type: ($allocState, $allocFactsFact) => Str;
Verdict(s, f) == IF f.item = 1 THEN UnitVerdict(s, f) ELSE BulkVerdict(s, f)

\* @type: (Str, Str) => Str;
NextSlotState(cur, action) ==
  CASE action = "reserve" -> "reserved"
    [] action \in {"checkoutNow", "checkOut"} -> "checked_out"
    [] action \in {"returnAlloc", "cancelAlloc", "markLost"} -> "none"
    [] OTHER -> cur

\* @type: ($allocState, $allocFactsFact, Int) => Str;
WrittenUnitSlot(s, f, slot) ==
  IF f.item = 1 /\ f.slot = slot THEN NextSlotState(UnitSlot(s, slot), f.action)
  ELSE UnitSlot(s, slot)

\* @type: ($allocState, $allocFactsFact, Int) => Str;
WrittenBulkSlot(s, f, slot) ==
  IF f.item = 2 /\ f.slot = slot THEN NextSlotState(BulkSlot(s, slot), f.action)
  ELSE BulkSlot(s, slot)

\* @type: ($allocState, $allocFactsFact, Str, Str, Str) => Str;
WrittenUnitStatus(s, f, n1, n2, n3) ==
  LET anyRes == CountReserved(n1) + CountReserved(n2) + CountReserved(n3) > 0
  IN IF f.item /= 1 THEN s.us
     ELSE CASE f.action = "reserve" -> IF s.us = "available" THEN "reserved" ELSE s.us
            [] f.action \in {"checkoutNow", "checkOut"} -> "checked_out"
            [] f.action = "returnAlloc" -> IF anyRes THEN "reserved" ELSE "available"
            [] f.action = "cancelAlloc" -> IF s.us = "reserved" /\ ~anyRes THEN "available" ELSE s.us
            [] f.action = "markLost" -> "missing"
            [] f.action = "startMaint" -> "maintenance"
            [] f.action = "finishMaint" -> IF anyRes THEN "reserved" ELSE "available"
            [] OTHER -> s.us

\* @type: ($allocState, $allocFactsFact, Str) => $allocState;
Expected(s, f, verdict) ==
  IF verdict /= "written" THEN s
  ELSE LET n1 == WrittenUnitSlot(s, f, 1)
           n2 == WrittenUnitSlot(s, f, 2)
           n3 == WrittenUnitSlot(s, f, 3)
           nbq == IF f.item = 2 /\ f.action = "markLost" THEN s.bq - 1 ELSE s.bq
       IN Snapshot(WrittenUnitStatus(s, f, n1, n2, n3), n1, n2, n3, nbq,
                   WrittenBulkSlot(s, f, 1), WrittenBulkSlot(s, f, 2),
                   WrittenBulkSlot(s, f, 3))

Init ==
  /\ unitStatus := "available"
  /\ u1 := "none" /\ u2 := "none" /\ u3 := "none"
  /\ bulkQty := 2
  /\ b1 := "none" /\ b2 := "none" /\ b3 := "none"
  /\ safeSoFar := TRUE

\* @type: ($allocState, $allocFactsFact, $allocState, Bool) => Bool;
StepPasses(before, fact, after, previousSafe) ==
  LET want == Verdict(before, fact)
  IN ObservedStepMatches(previousSafe, fact.outcome, want, after, Expected(before, fact, want))

ApplyCommand ==
  \E index \in AllocFactsIndices :
    LET fact == AllocFactsAt(index)
        post == After(fact)
    IN /\ Current = Before(fact)
       /\ unitStatus' := post.us
       /\ u1' := post.u1 /\ u2' := post.u2 /\ u3' := post.u3
       /\ bulkQty' := post.bq
       /\ b1' := post.b1 /\ b2' := post.b2 /\ b3' := post.b3
       /\ safeSoFar' := StepPasses(Current, fact, post, safeSoFar)

Safety ==
  /\ unitStatus \in UnitStatuses
  /\ u1 \in SlotStates /\ u2 \in SlotStates /\ u3 \in SlotStates
  /\ bulkQty \in 0..2
  /\ b1 \in SlotStates /\ b2 \in SlotStates /\ b3 \in SlotStates
  /\ safeSoFar = TRUE
  /\ ValidAllocations(Current)
  /\ FactDomain

Next == ApplyCommand \/ UNCHANGED <<unitStatus, u1, u2, u3, bulkQty, b1, b2, b3, safeSoFar>>
=================================================================================
