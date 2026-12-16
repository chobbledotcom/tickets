---------------------------- MODULE StockAllocations ----------------------------
\* Stock allocations assign warehouse items to dated customer order lines.
\* One single item can be reserved for non-overlapping days (Saturday and
\* Sunday), but never for overlapping days and never physically checked out
\* twice at once. A manual hold blocks ordinary order assignments until staff
\* explicitly transfer it in one atomic step, and a failed kit transfer keeps
\* the manual hold intact. Two distinct bulk claims on the same booking line
\* keep separate allocation IDs so a command on one cannot clear the other,
\* competing terminal events cannot apply loss twice, bulk maintenance blocks
\* new assignments and check-outs, replay keys stay bound to their original
\* command even after status transitions, and keyed scanner move retries return
\* their stored receipt even after a later move changes live location.
EXTENDS Apalache, Integers, ModelRules, StockAllocationsData

\* stockAllocationsModel in scripts/verify-models/stock-allocations.ts supplies
\* AllocFacts. It runs allocateStockToBooking, commitReviewedStockAssignment,
\* transitionStockAllocations, transitionStockItem, and moveStockItem against a
\* real database with one unit item (linked to one missing required accessory),
\* one bulk item of quantity two, three locations (home, b2, b3), and three
\* dated order slots: slot 1 (Saturday, tracking two distinct bulk claim IDs),
\* slot 2 (Saturday to Sunday), and slot 3 (Sunday).
\* Observed: the outcome and the stored item, location, replay-key, move-receipt,
\* and slot states before and after each command. The expected result below uses
\* no production guard.
\* Assumed: each transaction finishes before the next command starts.
\* The model covers one unit item, one missing required accessory, one bulk
\* item, quantity one per allocation, two bulk claims on slot 1, competing
\* terminal events on a lost claim ID, one ordinary replay key, one transfer
\* replay key on slot 1, one keyed scanner move across three bins, and three
\* fixed date slots. It does not check HTTP responses, database locks, or
\* eventual progress.
VARIABLES
  \* Stored snapshot of unit/bulk status, unit loc, bulk qty, active claims, and replay keys.
  \* @typeAlias: allocState = { us: Str, ul: Str, u1: Str, u2: Str, u3: Str, bs: Str, bq: Int, b1: Str, b1b: Str, b2: Str, b3: Str, ki: Str, ti: Str, mr: Str };
  \* @type: $allocState;
  state,
  \* Model evidence, not a stored value. One failed check keeps it false.
  \* @type: Bool;
  safeSoFar

UnitStatuses == {"available", "reserved", "checked_out", "maintenance", "missing"}
UnitLocs == {"home", "b2", "b3"}
BulkStatuses == {"available", "reserved", "maintenance"}
SlotStates == {"none", "reserved", "checked_out"}
KeyInitStates == {"none", "reserved"}
TransferKeyStates == {"none", "transferred"}
MoveReceipts == {"none", "b2_m0_p0_snot_movable"}
Slots == {1, 2, 3}
Items == {1, 2}

StateSpace ==
  [us : UnitStatuses, ul : UnitLocs, u1 : SlotStates, u2 : SlotStates, u3 : SlotStates,
   bs : BulkStatuses, bq : 0..2, b1 : SlotStates, b1b : SlotStates,
   b2 : SlotStates, b3 : SlotStates, ki : KeyInitStates, ti : TransferKeyStates,
   mr : MoveReceipts]

\* @type: (Str, Str, Str, Str, Str, Str, Int, Str, Str, Str, Str, Str, Str, Str) => $allocState;
Snapshot(us, ul, s1, s2, s3, bs, bq, k1, k1b, k2, k3, ki, ti, mr) ==
  [us |-> us, ul |-> ul, u1 |-> s1, u2 |-> s2, u3 |-> s3, bs |-> bs, bq |-> bq,
   b1 |-> k1, b1b |-> k1b, b2 |-> k2, b3 |-> k3, ki |-> ki, ti |-> ti, mr |-> mr]

\* @type: ($allocFactsFact) => $allocState;
Before(f) == Snapshot(f.beforeUnitStatus, f.beforeUnitLoc, f.beforeU1, f.beforeU2,
                      f.beforeU3, f.beforeBulkStatus, f.beforeBulkQty, f.beforeB1,
                      f.beforeB1b, f.beforeB2, f.beforeB3, f.beforeKeyInit,
                      f.beforeTransferKey, f.beforeMoveReceipt)
\* @type: ($allocFactsFact) => $allocState;
After(f) == Snapshot(f.afterUnitStatus, f.afterUnitLoc, f.afterU1, f.afterU2,
                     f.afterU3, f.afterBulkStatus, f.afterBulkQty, f.afterB1,
                     f.afterB1b, f.afterB2, f.afterB3, f.afterKeyInit,
                     f.afterTransferKey, f.afterMoveReceipt)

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
BulkSatActive(s) ==
  CountActive(s.b1) + CountActive(s.b1b) + CountActive(s.b2)

\* @type: ($allocState) => Int;
BulkActive(s) == BulkSatActive(s) + CountActive(s.b3)

\* @type: ($allocState) => Int;
BulkOut(s) ==
  CountOut(s.b1) + CountOut(s.b1b) + CountOut(s.b2) + CountOut(s.b3)

\* Manual hold: reserved item with zero active order allocations.
\* @type: ($allocState) => Bool;
UnitManualHold(s) == s.us = "reserved" /\ UnitReserved(s) = 0 /\ UnitOut(s) = 0

\* @type: ($allocState) => Bool;
BulkManualHold(s) == s.bs = "reserved" /\ BulkActive(s) = 0

\* Slot 1 (Sat) overlaps slot 2 (Sat-Sun). Slot 3 (Sun) overlaps slot 2.
\* Slots 1 and 3 are adjacent and do not overlap unless slot 3 is checked out
\* early on Friday, which extends custody across Friday and Saturday.
\* @type: (Int, Int) => Bool;
Overlaps(a, b) == a = b \/ a = 2 \/ b = 2

\* Peak active bulk count on any day covered by a new allocation on `slot`.
\* On Friday, a checked-out Sunday loan occupies Saturday too, and checking out
\* Sunday early covers both Saturday and Sunday.
\* @type: ($allocState, Int, Bool) => Int;
BulkPeakFor(s, slot, needCheckout) ==
  LET sat == BulkSatActive(s) + CountOut(s.b3)
      sun == CountActive(s.b2) + CountActive(s.b3)
  IN IF slot = 1 THEN sat
     ELSE IF slot = 3 /\ ~needCheckout THEN sun
     ELSE IF sat >= sun THEN sat ELSE sun

\* Whether transitioning an existing reserved bulk slot to checked_out on Friday
\* exceeds physical checkout capacity or peak simultaneous day capacity.
\* @type: ($allocState, Int) => Bool;
BulkCheckOutExceeds(s, slot) ==
  LET satAfter == BulkSatActive(s) + OneIf(s.b3 = "checked_out" \/ slot = 3)
      sunAfter == CountActive(s.b2) + CountActive(s.b3)
  IN BulkOut(s) + 1 > s.bq \/ satAfter > s.bq \/ (slot /= 1 /\ sunAfter > s.bq)

\* Core warehouse invariants: no overlapping active unit allocations, no early
\* Sunday checkout while Saturday is active, at most one physical check-out on
\* the unit, synchronised unit status, bulk manual hold has no active order
\* claims, bulk maintenance has no physical check-outs, and bulk check-outs <= bq.
\* @type: ($allocState) => Bool;
ValidAllocations(s) ==
  /\ s \in StateSpace
  /\ ~(IsActive(s.u1) /\ IsActive(s.u2))
  /\ ~(IsActive(s.u2) /\ IsActive(s.u3))
  /\ ~(s.u3 = "checked_out" /\ IsActive(s.u1))
  /\ UnitOut(s) <= 1
  /\ (UnitOut(s) = 1 => s.us = "checked_out")
  /\ (s.us = "available" => UnitOut(s) = 0 /\ UnitReserved(s) = 0)
  /\ (s.bs = "reserved" => BulkActive(s) = 0)
  /\ (s.bs = "maintenance" => BulkOut(s) = 0)
  /\ BulkOut(s) <= s.bq

\* @type: ($allocFactsFact) => Bool;
CommandInScope(f) ==
  CASE f.action \in {"reserve", "checkoutNow", "checkOut", "returnAlloc",
                     "cancelAlloc", "markLost", "transferHold"} ->
         f.item \in Items /\ f.slot \in Slots
    [] f.action \in {"startMaint", "finishMaint", "manualReserve", "manualRelease"} ->
         f.item \in Items /\ f.slot = 0
    [] f.action \in {"manualCheckout", "manualCheckIn", "moveKey", "moveLater",
                     "replayMove", "replayMoveConflict"} ->
         f.item = 1 /\ f.slot = 0
    [] f.action \in {"reserveKey", "replayReserved", "replayCheckedOut",
                     "transferHoldFailKit", "transferHoldKey", "replayTransfer"} ->
         f.item = 1 /\ f.slot = 1
    [] f.action \in {"staleMarkLost", "returnAfterLost"} ->
         f.item = 2 /\ f.slot = 1
    [] OTHER -> FALSE

FactDomain ==
  /\ AllocFactsCount > 0
  /\ \A f \in AllocFacts :
       ValidAllocations(Before(f)) /\ CommandInScope(f)

\* @type: ($allocState, Int) => Bool;
UnitHasOverlap(s, slot) ==
  \/ \E other \in Slots : Overlaps(slot, other) /\ IsActive(UnitSlot(s, other))
  \/ (slot = 1 /\ s.u3 = "checked_out")

\* @type: ($allocState, Int) => Bool;
UnitEarlyCheckoutConflict(s, slot) ==
  slot = 3 /\ IsActive(s.u1)

\* @type: ($allocState, Int, Bool) => Str;
UnitOverlapVerdict(s, slot, isCheckout) ==
  IF UnitHasOverlap(s, slot) \/ (isCheckout /\ UnitEarlyCheckoutConflict(s, slot))
  THEN "date_conflict"
  ELSE "written"

\* @type: ($allocState, Str) => Str;
UnitCheckoutVerdict(s, onReady) ==
  IF s.us = "checked_out" \/ UnitOut(s) >= 1 THEN "item_checked_out"
  ELSE IF s.us \notin {"available", "reserved"} THEN "item_unavailable"
  ELSE onReady

\* @type: (Str, Str) => Str;
TerminalVerdict(cur, action) ==
  CASE action \in {"returnAlloc", "markLost"} ->
         IF cur = "checked_out" THEN "written" ELSE "refused"
    [] action = "cancelAlloc" ->
         IF cur = "reserved" THEN "written" ELSE "refused"
    [] OTHER -> "refused"

\* Pick the target claim on bulk slot 1 (b1 first, else b1b) matching an action.
\* @type: ($allocState, Int, Str) => Str;
BulkTargetState(s, slot, action) ==
  IF slot /= 1 THEN BulkSlot(s, slot)
  ELSE IF action \in {"returnAlloc", "markLost"} THEN
         IF s.b1 = "checked_out" THEN s.b1 ELSE s.b1b
       ELSE IF action \in {"checkOut", "cancelAlloc"} THEN
         IF s.b1 = "reserved" THEN s.b1 ELSE s.b1b
       ELSE s.b1

\* @type: ($allocState, Int, Bool) => Str;
BulkCapacityVerdict(s, slot, needCheckout) ==
  IF BulkManualHold(s) THEN "manual_hold"
  ELSE IF s.bs /= "available" THEN "item_unavailable"
  ELSE IF (needCheckout /\ BulkOut(s) + 1 > s.bq) \/ BulkPeakFor(s, slot, needCheckout) + 1 > s.bq
  THEN "insufficient_quantity"
  ELSE "written"

\* @type: ($allocState, Str) => Str;
ReplayVerdict(s, requested) ==
  IF s.ki = requested THEN "replayed" ELSE "idempotency_conflict"

\* @type: ($allocState, Str) => Str;
UnitManualVerdict(s, action) ==
  LET hasAny == UnitOut(s) > 0 \/ UnitReserved(s) > 0
  IN CASE action = "manualReserve" ->
            IF hasAny THEN "has_active_allocations"
            ELSE IF s.us = "available" THEN "written" ELSE "refused"
       [] action = "manualRelease" ->
            IF hasAny THEN "has_active_allocations"
            ELSE IF s.us = "reserved" THEN "written" ELSE "refused"
       [] action = "manualCheckout" ->
            IF hasAny THEN "has_active_allocations"
            ELSE IF s.us \in {"available", "reserved"} THEN "written" ELSE "refused"
       [] action = "manualCheckIn" ->
            IF UnitOut(s) > 0 THEN "has_active_allocations"
            ELSE IF s.us \in {"checked_out", "missing"} THEN "written" ELSE "refused"
       [] OTHER -> "refused"

\* @type: (Str, Int, Str) => Str;
MaintVerdict(status, outCount, action) ==
  CASE action = "startMaint" ->
         IF outCount > 0 THEN "has_active_allocations"
         ELSE IF status \in {"available", "reserved"} THEN "written"
         ELSE "refused"
    [] action = "finishMaint" ->
         IF status = "maintenance" THEN "written" ELSE "refused"
    [] OTHER -> "refused"

\* @type: ($allocState) => Str;
UnitMoveVerdict(s) ==
  IF s.us \notin {"available", "reserved"} THEN "not_movable" ELSE "written"

\* @type: ($allocState, $allocFactsFact) => Str;
UnitVerdict(s, f) ==
  LET cur == UnitSlot(s, f.slot)
  IN CASE f.action \in {"reserve", "reserveKey"} ->
            IF f.action = "reserveKey" /\ s.ki /= "none" THEN "idempotency_conflict"
            ELSE IF UnitManualHold(s) THEN "manual_hold"
            ELSE IF s.us \notin {"available", "reserved", "checked_out"} THEN "item_unavailable"
            ELSE UnitOverlapVerdict(s, f.slot, FALSE)
       [] f.action = "replayReserved" -> ReplayVerdict(s, "reserved")
       [] f.action = "replayCheckedOut" -> ReplayVerdict(s, "checked_out")
       [] f.action = "checkoutNow" ->
            IF UnitManualHold(s) THEN "manual_hold"
            ELSE UnitCheckoutVerdict(s, UnitOverlapVerdict(s, f.slot, TRUE))
       [] f.action = "transferHold" ->
            IF ~UnitManualHold(s) THEN "not_manual_hold" ELSE "written"
       [] f.action = "transferHoldFailKit" ->
            IF ~UnitManualHold(s) THEN "not_manual_hold" ELSE "kit_blocked"
       [] f.action = "transferHoldKey" ->
            IF s.ti /= "none" THEN "idempotency_conflict"
            ELSE IF ~UnitManualHold(s) THEN "not_manual_hold"
            ELSE "written"
       [] f.action = "replayTransfer" ->
            IF s.ti = "transferred" THEN "replayed" ELSE "not_manual_hold"
       [] f.action = "checkOut" ->
            IF cur /= "reserved" THEN "refused"
            ELSE UnitCheckoutVerdict(s, IF UnitEarlyCheckoutConflict(s, f.slot) THEN "date_conflict" ELSE "written")
       [] f.action \in {"startMaint", "finishMaint"} ->
            MaintVerdict(s.us, UnitOut(s), f.action)
       [] f.action \in {"manualReserve", "manualRelease", "manualCheckout", "manualCheckIn"} ->
            UnitManualVerdict(s, f.action)
       [] f.action = "moveKey" ->
            IF s.mr /= "none" THEN "idempotency_conflict"
            ELSE UnitMoveVerdict(s)
       [] f.action = "moveLater" -> UnitMoveVerdict(s)
       [] f.action = "replayMove" ->
            IF s.mr = "b2_m0_p0_snot_movable" THEN "replayed_b2_m0_p0_snot_movable"
            ELSE "not_movable"
       [] f.action = "replayMoveConflict" ->
            IF s.mr /= "none" THEN "idempotency_conflict" ELSE "written"
       [] OTHER -> TerminalVerdict(cur, f.action)

\* @type: ($allocState, $allocFactsFact) => Str;
BulkVerdict(s, f) ==
  LET cur == BulkTargetState(s, f.slot, f.action)
  IN CASE f.action \in {"staleMarkLost", "returnAfterLost"} -> "stale"
       [] f.action = "reserve" -> BulkCapacityVerdict(s, f.slot, FALSE)
       [] f.action = "checkoutNow" -> BulkCapacityVerdict(s, f.slot, TRUE)
       [] f.action = "transferHold" ->
            IF ~BulkManualHold(s) THEN "not_manual_hold"
            ELSE IF 1 > s.bq THEN "insufficient_quantity"
            ELSE "written"
       [] f.action = "checkOut" ->
            IF cur /= "reserved" THEN "refused"
            ELSE IF s.bs /= "available" THEN "item_unavailable"
            ELSE IF BulkCheckOutExceeds(s, f.slot) THEN "insufficient_quantity"
            ELSE "written"
       [] f.action \in {"startMaint", "finishMaint"} ->
            MaintVerdict(s.bs, BulkOut(s), f.action)
       [] f.action = "manualReserve" ->
            IF BulkActive(s) > 0 THEN "has_active_allocations"
            ELSE IF s.bs = "available" THEN "written" ELSE "refused"
       [] f.action = "manualRelease" ->
            IF BulkActive(s) > 0 THEN "has_active_allocations"
            ELSE IF s.bs = "reserved" THEN "written" ELSE "refused"
       [] OTHER -> TerminalVerdict(cur, f.action)

\* @type: ($allocState, $allocFactsFact) => Str;
Verdict(s, f) == IF f.item = 1 THEN UnitVerdict(s, f) ELSE BulkVerdict(s, f)

\* @type: (Str, Str) => Str;
NextSlotState(cur, action) ==
  CASE action \in {"reserve", "reserveKey", "transferHold", "transferHoldKey"} -> "reserved"
    [] action \in {"checkoutNow", "checkOut"} -> "checked_out"
    [] action \in {"returnAlloc", "cancelAlloc", "markLost"} -> "none"
    [] OTHER -> cur

\* @type: ($allocState, $allocFactsFact, Int) => Str;
WrittenUnitSlot(s, f, slot) ==
  IF f.item = 1 /\ f.slot = slot THEN NextSlotState(UnitSlot(s, slot), f.action)
  ELSE UnitSlot(s, slot)

\* Whether a bulk slot-1 command acts on claim A (b1) rather than claim B (b1b).
\* @type: ($allocState, Str) => Bool;
TargetsBulkB1(s, action) ==
  CASE action \in {"reserve", "checkoutNow", "transferHold"} -> s.b1 = "none"
    [] action \in {"returnAlloc", "markLost"} -> s.b1 = "checked_out"
    [] action \in {"checkOut", "cancelAlloc"} -> s.b1 = "reserved"
    [] OTHER -> FALSE

\* @type: ($allocState, $allocFactsFact, Int) => Str;
WrittenBulkSlot(s, f, slot) ==
  IF f.item /= 2 \/ f.slot /= slot THEN BulkSlot(s, slot)
  ELSE IF slot = 1 THEN
         IF TargetsBulkB1(s, f.action) THEN NextSlotState(s.b1, f.action) ELSE s.b1
       ELSE NextSlotState(BulkSlot(s, slot), f.action)

\* @type: ($allocState, $allocFactsFact) => Str;
WrittenBulkB1b(s, f) ==
  IF f.item = 2 /\ f.slot = 1 /\ ~TargetsBulkB1(s, f.action)
  THEN NextSlotState(s.b1b, f.action)
  ELSE s.b1b

\* @type: ($allocState, $allocFactsFact, Str, Str, Str) => Str;
WrittenUnitStatus(s, f, n1, n2, n3) ==
  LET anyRes == CountReserved(n1) + CountReserved(n2) + CountReserved(n3) > 0
  IN IF f.item /= 1 THEN s.us
     ELSE CASE f.action \in {"reserve", "reserveKey"} ->
                 IF s.us = "available" THEN "reserved" ELSE s.us
            [] f.action \in {"transferHold", "transferHoldKey", "manualReserve"} -> "reserved"
            [] f.action \in {"checkoutNow", "checkOut", "manualCheckout"} -> "checked_out"
            [] f.action = "manualRelease" -> "available"
            [] f.action \in {"returnAlloc", "finishMaint", "manualCheckIn"} ->
                 IF anyRes THEN "reserved" ELSE "available"
            [] f.action = "cancelAlloc" -> IF s.us = "reserved" /\ ~anyRes THEN "available" ELSE s.us
            [] f.action = "markLost" -> "missing"
            [] f.action = "startMaint" -> "maintenance"
            [] OTHER -> s.us

\* @type: ($allocState, $allocFactsFact) => Str;
WrittenBulkStatus(s, f) ==
  IF f.item /= 2 THEN s.bs
  ELSE CASE f.action = "startMaint" -> "maintenance"
         [] f.action = "manualReserve" -> "reserved"
         [] f.action \in {"finishMaint", "manualRelease", "transferHold"} -> "available"
         [] OTHER -> s.bs

\* @type: ($allocState, $allocFactsFact, Str) => $allocState;
Expected(s, f, verdict) ==
  IF verdict /= "written" THEN s
  ELSE LET n1 == WrittenUnitSlot(s, f, 1)
           n2 == WrittenUnitSlot(s, f, 2)
           n3 == WrittenUnitSlot(s, f, 3)
           nbq == IF f.item = 2 /\ f.action = "markLost" THEN s.bq - 1 ELSE s.bq
           nki == IF f.action = "reserveKey" THEN "reserved" ELSE s.ki
           nti == IF f.action = "transferHoldKey" THEN "transferred" ELSE s.ti
           nul == IF f.item = 1 /\ f.action = "moveKey" THEN "b2"
                  ELSE IF f.item = 1 /\ f.action = "moveLater" THEN "b3"
                  ELSE s.ul
           nmr == IF f.item = 1 /\ f.action = "moveKey" THEN "b2_m0_p0_snot_movable" ELSE s.mr
       IN Snapshot(WrittenUnitStatus(s, f, n1, n2, n3), nul, n1, n2, n3,
                   WrittenBulkStatus(s, f), nbq,
                   WrittenBulkSlot(s, f, 1), WrittenBulkB1b(s, f),
                   WrittenBulkSlot(s, f, 2), WrittenBulkSlot(s, f, 3),
                   nki, nti, nmr)

Init ==
  /\ state := Snapshot("available", "home", "none", "none", "none", "available", 2, "none", "none", "none", "none", "none", "none", "none")
  /\ safeSoFar := TRUE

\* @type: ($allocState, $allocFactsFact, $allocState, Bool) => Bool;
StepPasses(before, fact, after, previousSafe) ==
  LET want == Verdict(before, fact)
  IN ObservedStepMatches(previousSafe, fact.outcome, want, after, Expected(before, fact, want))

ApplyCommand ==
  \E index \in AllocFactsIndices :
    LET fact == AllocFactsAt(index)
        post == After(fact)
    IN /\ state = Before(fact)
       /\ state' := post
       /\ safeSoFar' := StepPasses(state, fact, post, safeSoFar)

Safety ==
  /\ safeSoFar = TRUE
  /\ ValidAllocations(state)
  /\ FactDomain

Next ==
  ApplyCommand \/ UNCHANGED <<state, safeSoFar>>
=================================================================================
