---------------------------- MODULE StockAllocations ----------------------------
\* Stock allocations assign warehouse items to dated customer order lines.
\* One single item can be reserved for non-overlapping days (Saturday and
\* Sunday), but never for overlapping days and never physically checked out
\* twice at once. A hold reserves a quantity until the end of a site day.
\* It is not an item status. For example, one of two chairs stays on hold
\* after the other hold ends on Friday. A transfer must replace one hold
\* with the reviewed order and kit, or leave it intact. A late loan or a
\* loss can expose a shortage. Neither erases the next customer's claim.
\* A retry must report the original operation and the current state once.
EXTENDS Apalache, Integers, ModelRules, StockAllocationsData

\* stockAllocationsModel in scripts/verify-models/stock/allocations.ts supplies
\* AllocFacts. It runs allocateStockToBooking, commitReviewedStockAssignment,
\* approveStockPlan, transitionStockAllocations, transitionStockItem,
\* createStockHold, releaseStockHold and moveStockItem against a database
\* with one unit item (a tent with a missing peg), one pooled batch of two chairs,
\* bins B2 and B3, and three dated order slots: slot 1 (Saturday, tracking two distinct
\* bulk claim IDs), slot 2 (Saturday to Sunday), and slot 3 (Sunday).
\* stockLocationWrites moves SHELF from SITE to DEPOT. Bin B2 keeps its ID.
\* Observed: the bin path, movement count for the unit, receipt, allocation
\* rows, activeHoldsQuery, hold history and item states on both sides of a call.
\* loadStockAllocationLossImpact supplies the review and its affected orders.
\* moveStockItem returns the original receipt and live path. stockCommandOutcome
\* reports the original action and live status for reviewed reservations,
\* transfers, and real approveStockPlan replays. No production guard sets the laws.
\* Assumed: each transaction finishes before the next command starts.
\* The dates are Friday through Sunday. Each order assignment and each hold
\* takes one unit. This is not evidence about locks, HTTP, or eventual progress.
\* The rules describe possible states, not a fixed sequence. == defines a rule.
VARIABLES
  \* ul is the current bin ID. path is B2's live path. mr identifies the
  \* stored receipt. pk marks whether the weekend plan has committed.
  \* reviewed is the reviewed reservation's current status.
  \* movements counts all history rows for the unit, not just keyed moves.
  \* uh, fh, wh and sh track the tent, Friday, weekend and Sunday holds.
  \* held counts live units. links checks the transferred allocation IDs.
  \* peg and ps are the accessory assignment and item status. rows counts all
  \* allocation rows, including terminal ones. singles checks their quantities.
  \* loss records the last review, not an automatic refresh after a change.
  \* @typeAlias: allocState = { us: Str, ul: Str, u1: Str, u2: Str, u3: Str, bs: Str, bq: Int, b1: Str, b1b: Str, b2: Str, b3: Str, ki: Str, ti: Str, mr: Str, pk: Str, path: Str, reviewed: Str, movements: Int, day: Str, uh: Str, fh: Str, wh: Str, sh: Str, held: Int, links: Bool, peg: Str, ps: Str, rows: Int, singles: Bool, loss: Str };
  \* @type: $allocState;
  state,
  \* Model evidence, not a stored value. One failed check keeps it false.
  \* @type: Bool;
  safeSoFar

UnitStatuses == {"available", "reserved", "checked_out", "maintenance", "missing"}
UnitLocs == {"home", "b2", "b3"}
BulkStatuses == {"available", "maintenance"}
SlotStates == {"none", "reserved", "checked_out"}
KeyInitStates == {"none", "reserved"}
TransferKeyStates == {"none", "reserved", "cancelled"}
PlanKeyStates == {"none", "approved"}
MoveReceipts == {"none", "b2_SITE/SHELF/B2_m0_p0_snot_movable"}
BinPaths == {"SITE/SHELF/B2", "DEPOT/SHELF/B2"}
Slots == {1, 2, 3}
Items == {1, 2}

StateSpace ==
  [us : UnitStatuses, ul : UnitLocs, u1 : SlotStates, u2 : SlotStates, u3 : SlotStates,
   bs : BulkStatuses, bq : 0..2, b1 : SlotStates, b1b : SlotStates,
   b2 : SlotStates, b3 : SlotStates, ki : KeyInitStates, ti : TransferKeyStates,
   mr : MoveReceipts, pk : PlanKeyStates, path : BinPaths,
   reviewed : TransferKeyStates, movements : 1..32, day : {"2026-06-12", "2026-06-13", "2026-06-14"},
   uh : {"none", "open", "transferred"}, fh : {"none", "open", "expired"},
   wh : {"none", "open", "released"}, sh : {"none", "open", "transferred"},
   held : 0..2, links : BOOLEAN, peg : TransferKeyStates, ps : {"missing", "available", "reserved"},
   rows : 0..32, singles : BOOLEAN, loss : {"none", "unit:0", "bulk:0", "bulk:2"}]

\* @type: (Str, Str, Str, Str, Str, Str, Int, Str, Str, Str, Str, Str, Str, Str, Str, Str, Str, Int, Str, Str, Str, Str, Str, Int, Bool, Str, Str, Int, Bool, Str) => $allocState;
Snapshot(us, ul, s1, s2, s3, bs, bq, k1, k1b, k2, k3, ki, ti, mr, pk, path, reviewed, movements,
         day, uh, fh, wh, sh, held, links, peg, ps, rows, singles, loss) ==
  [us |-> us, ul |-> ul, u1 |-> s1, u2 |-> s2, u3 |-> s3, bs |-> bs, bq |-> bq,
   b1 |-> k1, b1b |-> k1b, b2 |-> k2, b3 |-> k3, ki |-> ki, ti |-> ti, mr |-> mr,
   pk |-> pk, path |-> path, reviewed |-> reviewed, movements |-> movements,
   day |-> day, uh |-> uh, fh |-> fh, wh |-> wh, sh |-> sh, held |-> held, links |-> links,
   peg |-> peg, ps |-> ps, rows |-> rows, singles |-> singles, loss |-> loss]

\* @type: ($allocFactsFact) => $allocState;
Before(f) == Snapshot(f.beforeUnitStatus, f.beforeUnitLoc, f.beforeU1, f.beforeU2,
                      f.beforeU3, f.beforeBulkStatus, f.beforeBulkQty, f.beforeB1,
                      f.beforeB1b, f.beforeB2, f.beforeB3, f.beforeKeyInit,
                      f.beforeTransferKey, f.beforeMoveReceipt, f.beforePlanKey,
                      f.beforeBinPath, f.beforeReviewed, f.beforeUnitMovements,
                      f.beforeDay, f.beforeUnitHold, f.beforeFridayHold, f.beforeWeekendHold,
                      f.beforeSundayHold, f.beforeHeld, f.beforeHoldLinks, f.beforePeg,
                      f.beforePegStatus, f.beforeRows, f.beforeSingleUnits, f.beforeLossReview)
\* @type: ($allocFactsFact) => $allocState;
After(f) == Snapshot(f.afterUnitStatus, f.afterUnitLoc, f.afterU1, f.afterU2,
                     f.afterU3, f.afterBulkStatus, f.afterBulkQty, f.afterB1,
                     f.afterB1b, f.afterB2, f.afterB3, f.afterKeyInit,
                     f.afterTransferKey, f.afterMoveReceipt, f.afterPlanKey,
                     f.afterBinPath, f.afterReviewed, f.afterUnitMovements,
                     f.afterDay, f.afterUnitHold, f.afterFridayHold, f.afterWeekendHold,
                     f.afterSundayHold, f.afterHeld, f.afterHoldLinks, f.afterPeg,
                     f.afterPegStatus, f.afterRows, f.afterSingleUnits, f.afterLossReview)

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

\* These holds start today. The Friday hold has no effect on weekend hires.
\* @type: ($allocState) => Bool;
UnitManualHold(s) == s.uh = "open"

\* @type: ($allocState) => Int;
BulkHeld(s) == OneIf(s.wh = "open") + OneIf(s.sh = "open")

\* Slot 1 (Sat) overlaps slot 2 (Sat-Sun). Slot 3 (Sun) overlaps slot 2.
\* Slots 1 and 3 are adjacent and do not overlap unless slot 3 is checked out
\* early on Friday, which extends custody across Friday and Saturday.
\* @type: (Int, Int) => Bool;
Overlaps(a, b) == a = b \/ a = 2 \/ b = 2

\* A Sunday checkout on Friday or Saturday also occupies Saturday.
\* @type: ($allocState, Int, Bool) => Int;
BulkPeakFor(s, slot, needCheckout) ==
  LET sat == BulkSatActive(s) + CountOut(s.b3) + BulkHeld(s)
      sun == CountActive(s.b2) + CountActive(s.b3) + BulkHeld(s)
  IN IF slot = 1 THEN sat
     ELSE IF slot = 3 /\ ~needCheckout THEN sun
     ELSE IF sat >= sun THEN sat ELSE sun

\* A Sunday checkout must also count a Saturday loan that did not return.
\* @type: ($allocState, Int) => Bool;
BulkCheckOutExceeds(s, slot) ==
  LET satAfter == BulkSatActive(s) + OneIf(s.b3 = "checked_out" \/ slot = 3)
      late == IF s.day = "2026-06-14" THEN CountOut(s.b1) + CountOut(s.b1b) ELSE 0
      sunAfter == CountActive(s.b2) + CountActive(s.b3) + late
  IN BulkOut(s) + 1 > s.bq \/ (s.day /= "2026-06-14" /\ satAfter > s.bq)
     \/ (slot /= 1 /\ sunAfter > s.bq)

\* Limit physical loans, not future promises. A loss can leave two orders
\* for Sunday but only one chair. The next guard must still apply.
\* @type: ($allocState) => Bool;
ValidAllocations(s) ==
  /\ s \in StateSpace
  /\ ~(IsActive(s.u1) /\ IsActive(s.u2))
  /\ ~(IsActive(s.u2) /\ IsActive(s.u3))
  /\ ~(s.u3 = "checked_out" /\ IsActive(s.u1))
  /\ UnitOut(s) <= 1
  /\ (UnitOut(s) = 1 => s.us = "checked_out")
  /\ (s.us = "available" => UnitOut(s) = 0 /\ UnitReserved(s) = 0)
  /\ s.singles /\ s.links
  /\ s.held = BulkHeld(s) + OneIf(s.fh = "open") + OneIf(UnitManualHold(s))
  /\ (s.ti = s.peg)
  /\ (s.uh = "transferred" <=> s.ti /= "none")
  /\ (s.bs = "maintenance" => BulkOut(s) = 0)
  /\ BulkOut(s) <= s.bq

\* @type: ($allocFactsFact) => Bool;
CommandInScope(f) ==
  CASE f.action \in {"reserve", "checkoutNow", "checkOut", "returnAlloc",
                     "cancelAlloc", "previewLoss", "wrongLoss", "markLost", "transferHold"} ->
         f.item \in Items /\ f.slot \in Slots
    [] f.action \in {"startMaint", "finishMaint", "releaseHold"} ->
         f.item \in Items /\ f.slot = 0
    [] f.action \in {"manualCheckout", "manualCheckIn", "moveKey", "moveLater",
                     "moveShelf", "replayMove", "replayMoveConflict", "holdUnit", "restorePeg"} ->
         f.item = 1 /\ f.slot = 0
    [] f.action = "transferExpired" -> f.item = 2 /\ f.slot = 3
    [] f.action \in {"approvePlan", "replayPlan", "holdWeekend", "holdFriday",
                     "holdSunday", "saturday", "sunday"} ->
         f.item = 2 /\ f.slot = 0
    [] f.action \in {"reserveKey", "replayReserved", "replayCheckedOut",
                     "reserveReviewed", "replayReviewed",
                     "transferHoldFailKit", "transferHoldKey", "replayTransfer"} ->
         f.item = 1 /\ f.slot = 1
    [] f.action = "returnReviewed" ->
         f.item = 1 /\ f.slot = 1 /\ f.expectedPath \in BinPaths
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
  CASE action \in {"returnAlloc", "returnReviewed", "markLost"} ->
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
  IF BulkHeld(s) = s.bq THEN "manual_hold"
  ELSE IF s.bs /= "available" THEN "item_unavailable"
  ELSE IF (needCheckout /\ BulkOut(s) + 1 > s.bq) \/ BulkPeakFor(s, slot, needCheckout) + 1 > s.bq
  THEN "insufficient_quantity"
  ELSE "written"

\* @type: ($allocState, Str) => Str;
ReplayVerdict(s, requested) ==
  IF s.ki = requested THEN "replayed" ELSE "idempotency_conflict"

\* @type: ($allocState, Str) => Str;
UnitManualVerdict(s, action) ==
  LET hasAny == UnitOut(s) > 0 \/ UnitReserved(s) > 0 \/ UnitManualHold(s)
  IN CASE action = "manualCheckout" ->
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

\* The receipt must retain the old path and skipped peg. The live path
\* must follow the shelf even before staff move the tent to another bin.
\* @type: ($allocState) => Str;
MoveReplayVerdict(s) ==
  IF s.mr = "none" THEN "not_movable"
  ELSE IF s.ul = "b2" THEN
         IF s.path = "DEPOT/SHELF/B2"
         THEN "replayed_b2_SITE/SHELF/B2_m0_p0_snot_movable_now_DEPOT/SHELF/B2"
         ELSE "replayed_b2_SITE/SHELF/B2_m0_p0_snot_movable_now_SITE/SHELF/B2"
  ELSE IF s.ul = "b3"
       THEN "replayed_b2_SITE/SHELF/B2_m0_p0_snot_movable_now_SITE/B3"
  ELSE "replayed_b2_SITE/SHELF/B2_m0_p0_snot_movable_now_SITE"

\* Both Sunday claims lose coverage when stock falls from two to one.
\* @type: ($allocState, Int) => Str;
Impact(s, item) ==
  IF item = 1 THEN "unit:0"
  ELSE IF IsActive(s.b2) /\ IsActive(s.b3) THEN "bulk:2" ELSE "bulk:0"

\* @type: ($allocState, $allocFactsFact) => Str;
UnitVerdict(s, f) ==
  LET cur == UnitSlot(s, f.slot)
  IN CASE f.action \in {"reserve", "reserveKey", "reserveReviewed"} ->
            IF f.action = "reserveKey" /\ s.ki /= "none" THEN "idempotency_conflict"
            ELSE IF f.action = "reserveReviewed" /\ s.reviewed /= "none" THEN "idempotency_conflict"
            ELSE IF UnitManualHold(s) THEN "manual_hold"
            ELSE IF s.us \notin {"available", "reserved", "checked_out"} THEN "item_unavailable"
            ELSE UnitOverlapVerdict(s, f.slot, FALSE)
       [] f.action = "replayReserved" -> ReplayVerdict(s, "reserved")
       [] f.action = "replayReviewed" ->
            IF s.reviewed = "cancelled" THEN "replayed_reserved_cancelled"
            ELSE IF s.reviewed = "reserved" THEN "replayed_reserved_reserved"
            ELSE "refused"
       [] f.action = "returnReviewed" ->
            IF cur /= "checked_out" THEN "refused"
            ELSE IF s.ul /= "b2" \/ s.path /= f.expectedPath THEN "return_destination_changed"
            ELSE "written"
       [] f.action = "replayCheckedOut" -> ReplayVerdict(s, "checked_out")
       [] f.action = "checkoutNow" ->
            IF UnitManualHold(s) THEN "manual_hold"
            ELSE UnitCheckoutVerdict(s, UnitOverlapVerdict(s, f.slot, TRUE))
       [] f.action = "holdUnit" -> "written"
       [] f.action = "restorePeg" -> IF s.ps = "missing" THEN "written" ELSE "refused"
       [] f.action = "releaseHold" -> IF UnitManualHold(s) THEN "written" ELSE "stale"
       [] f.action \in {"transferHold", "transferHoldKey", "transferHoldFailKit"} ->
            IF ~UnitManualHold(s) THEN "not_manual_hold"
            ELSE IF f.action /= "transferHold" /\ s.ps = "missing" THEN "kit_blocked"
            ELSE UnitOverlapVerdict(s, f.slot, FALSE)
       [] f.action = "replayTransfer" ->
            IF s.ti = "cancelled" THEN "replayed_transferred_cancelled_cancelled:1"
            ELSE IF s.ti = "reserved" THEN "replayed_transferred_reserved_reserved:1"
            ELSE "not_manual_hold"
       [] f.action = "checkOut" ->
            IF cur /= "reserved" THEN "refused"
            ELSE UnitCheckoutVerdict(s, IF UnitEarlyCheckoutConflict(s, f.slot) THEN "date_conflict" ELSE "written")
       [] f.action \in {"startMaint", "finishMaint"} ->
            MaintVerdict(s.us, UnitOut(s), f.action)
       [] f.action \in {"manualCheckout", "manualCheckIn"} ->
            UnitManualVerdict(s, f.action)
       [] f.action = "moveKey" ->
            IF s.mr /= "none" THEN "idempotency_conflict"
            ELSE UnitMoveVerdict(s)
       [] f.action = "moveLater" -> UnitMoveVerdict(s)
       [] f.action = "moveShelf" -> "written"
       [] f.action = "replayMove" -> MoveReplayVerdict(s)
       [] f.action = "replayMoveConflict" ->
            IF s.mr /= "none" THEN "idempotency_conflict" ELSE "written"
       [] OTHER -> TerminalVerdict(cur, f.action)

\* @type: ($allocState, $allocFactsFact) => Str;
BulkVerdict(s, f) ==
  LET cur == BulkTargetState(s, f.slot, f.action)
  IN CASE f.action \in {"staleMarkLost", "returnAfterLost"} -> "stale"
       [] f.action = "approvePlan" ->
            IF s.pk /= "none" THEN "idempotency_conflict"
            ELSE IF BulkHeld(s) > 0 THEN "plan_changed"
            ELSE IF s.bs /= "available" THEN "item_unavailable"
            ELSE IF BulkActive(s) = 0 /\ s.bq >= 2 THEN "written"
            ELSE "insufficient_quantity"
       [] f.action = "replayPlan" ->
            IF s.pk = "approved" /\ s.b1 = "none" /\ s.b2 = "reserved" /\ s.b3 = "reserved"
            THEN "replayed_plan_cancelled:1,reserved:2"
            ELSE "refused"
       [] f.action = "reserve" -> BulkCapacityVerdict(s, f.slot, FALSE)
       [] f.action = "checkoutNow" -> BulkCapacityVerdict(s, f.slot, TRUE)
       [] f.action = "transferExpired" -> IF s.fh = "expired" THEN "not_manual_hold" ELSE "written"
       [] f.action = "transferHold" ->
            IF s.sh /= "open" THEN "not_manual_hold"
            ELSE IF BulkPeakFor(s, f.slot, FALSE) > s.bq THEN "insufficient_quantity"
            ELSE "written"
       [] f.action = "checkOut" ->
            IF cur /= "reserved" THEN "refused"
            ELSE IF s.bs /= "available" THEN "item_unavailable"
            ELSE IF BulkCheckOutExceeds(s, f.slot) THEN "insufficient_quantity"
            ELSE "written"
       [] f.action \in {"startMaint", "finishMaint"} ->
            MaintVerdict(s.bs, BulkOut(s), f.action)
       [] f.action \in {"holdWeekend", "holdFriday", "holdSunday"} ->
            IF f.action = "holdFriday" /\ s.fh /= "none" THEN "replayed"
            ELSE IF s.held + BulkOut(s) < s.bq THEN "written" ELSE "hold_unavailable"
       [] f.action = "releaseHold" -> IF s.wh = "open" THEN "written" ELSE "stale"
       [] f.action \in {"saturday", "sunday"} -> "written"
       [] OTHER -> TerminalVerdict(cur, f.action)

\* @type: ($allocState, $allocFactsFact) => Str;
Verdict(s, f) ==
  IF f.action = "previewLoss" THEN "written"
  ELSE IF f.action = "wrongLoss" \/ (f.action = "markLost" /\ s.loss /= Impact(s, f.item))
       THEN "loss_preview_changed"
  ELSE IF f.item = 1 THEN UnitVerdict(s, f) ELSE BulkVerdict(s, f)

\* @type: (Str, Str) => Str;
NextSlotState(cur, action) ==
  CASE action \in {"reserve", "reserveKey", "reserveReviewed", "transferHold", "transferHoldKey"} -> "reserved"
    [] action \in {"checkoutNow", "checkOut"} -> "checked_out"
    [] action \in {"returnAlloc", "returnReviewed", "cancelAlloc", "markLost"} -> "none"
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
  IF f.item = 2 /\ f.action = "approvePlan" THEN "reserved"
  ELSE IF f.item /= 2 \/ f.slot /= slot THEN BulkSlot(s, slot)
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
     ELSE CASE f.action \in {"reserve", "reserveKey", "reserveReviewed"} ->
                 IF s.us = "available" THEN "reserved" ELSE s.us
            [] f.action \in {"transferHold", "transferHoldKey"} -> "reserved"
            [] f.action \in {"checkoutNow", "checkOut", "manualCheckout"} -> "checked_out"
            [] f.action \in {"returnAlloc", "returnReviewed", "finishMaint", "manualCheckIn"} ->
                 IF anyRes THEN "reserved" ELSE "available"
            [] f.action = "cancelAlloc" -> IF s.us = "reserved" /\ ~anyRes THEN "available" ELSE s.us
            [] f.action = "markLost" -> "missing"
            [] f.action = "startMaint" -> "maintenance"
            [] OTHER -> s.us

\* @type: ($allocState, $allocFactsFact) => Str;
WrittenBulkStatus(s, f) ==
  IF f.item /= 2 THEN s.bs
  ELSE CASE f.action = "startMaint" -> "maintenance"
         [] f.action = "finishMaint" -> "available"
         [] OTHER -> s.bs

\* A move or change of status adds one history row. A return or a repair
\* can put the unit back on the shelf and then reserve it for the next order.
\* That adds two rows. A replay never enters this rule.
\* @type: ($allocState, $allocFactsFact, Str, Str) => Int;
WrittenMovements(s, f, status, loc) ==
  s.movements + OneIf(status /= s.us \/ loc /= s.ul)
    + OneIf(f.item = 1 /\ status = "reserved" /\
            f.action \in {"returnAlloc", "returnReviewed", "finishMaint", "manualCheckIn"})

\* A tracked slot-1 key starts reserved on its creation command and flips to
\* cancelled when slot 1 is cancelled.
\* @type: (Str, $allocFactsFact, Str) => Str;
NextKeyStatus(cur, f, createAction) ==
  IF f.action = createAction THEN "reserved"
  ELSE IF f.item = 1 /\ f.slot = 1 /\ f.action = "cancelAlloc" /\ cur = "reserved"
       THEN "cancelled" ELSE cur

\* A transfer creates one root and the selected kit. Approval creates three
\* rows. A terminal command never removes a row. A retry creates none.
\* @type: (Str) => Int;
AddedRows(action) ==
  CASE action = "approvePlan" -> 3
    [] action = "transferHoldKey" -> 2
    [] action \in {"reserve", "reserveKey", "reserveReviewed", "checkoutNow", "transferHold"} -> 1
    [] OTHER -> 0

\* No refusal or replay can change any stored value, even the history count.
\* @type: ($allocState, $allocFactsFact, Str) => $allocState;
Expected(s, f, verdict) ==
  IF verdict /= "written" THEN s
  ELSE LET n1 == WrittenUnitSlot(s, f, 1)
           n2 == WrittenUnitSlot(s, f, 2)
           n3 == WrittenUnitSlot(s, f, 3)
           nbq == IF f.item = 2 /\ f.action = "markLost" THEN s.bq - 1 ELSE s.bq
           nki == IF f.action = "reserveKey" THEN "reserved" ELSE s.ki
           nti == NextKeyStatus(s.ti, f, "transferHoldKey")
           nul == IF f.item = 1 /\ f.action = "moveKey" THEN "b2"
                  ELSE IF f.item = 1 /\ f.action = "moveLater" THEN "b3"
                  ELSE s.ul
           nmr == IF f.action = "moveKey" THEN "b2_SITE/SHELF/B2_m0_p0_snot_movable" ELSE s.mr
           npk == IF f.action = "approvePlan" THEN "approved" ELSE s.pk
           newPath == IF f.action = "moveShelf" THEN "DEPOT/SHELF/B2" ELSE s.path
           newReview == NextKeyStatus(s.reviewed, f, "reserveReviewed")
           nus == WrittenUnitStatus(s, f, n1, n2, n3)
           day == CASE f.action = "saturday" -> "2026-06-13"
                    [] f.action = "sunday" -> "2026-06-14"
                    [] OTHER -> s.day
           uh == IF f.action = "holdUnit" THEN "open"
                 ELSE IF f.action = "transferHoldKey" THEN "transferred" ELSE s.uh
           fh == IF f.action = "holdFriday" THEN "open"
                 ELSE IF f.action = "saturday" THEN "expired" ELSE s.fh
           wh == IF f.action = "holdWeekend" THEN "open"
                 ELSE IF f.action = "releaseHold" THEN "released" ELSE s.wh
           sh == IF f.action = "holdSunday" THEN "open"
                 ELSE IF f.action = "transferHold" THEN "transferred" ELSE s.sh
           held == OneIf(uh = "open") + OneIf(fh = "open") + OneIf(wh = "open") + OneIf(sh = "open")
           ps == IF f.action = "restorePeg" \/ (nti = "cancelled" /\ s.ti = "reserved") THEN "available"
                 ELSE IF f.action = "transferHoldKey" THEN "reserved" ELSE s.ps
           loss == IF f.action = "previewLoss" THEN Impact(s, f.item) ELSE s.loss
       IN Snapshot(nus, nul, n1, n2, n3,
                   WrittenBulkStatus(s, f), nbq,
                   WrittenBulkSlot(s, f, 1), WrittenBulkB1b(s, f),
                   WrittenBulkSlot(s, f, 2), WrittenBulkSlot(s, f, 3),
                   nki, nti, nmr, npk, newPath, newReview, WrittenMovements(s, f, nus, nul),
                   day, uh, fh, wh, sh, held, TRUE, nti, ps, s.rows + AddedRows(f.action), TRUE, loss)

\* The first history row records receipt of the unit at SITE.
Init ==
  /\ state := Snapshot("available", "home", "none", "none", "none", "available", 2, "none", "none",
                       "none", "none", "none", "none", "none", "none", "SITE/SHELF/B2", "none", 1,
                       "2026-06-12", "none", "none", "none", "none", 0, TRUE, "none", "missing", 0, TRUE, "none")
  /\ safeSoFar := TRUE

\* @type: ($allocState, $allocFactsFact, $allocState, Bool) => Bool;
StepPasses(before, fact, after, previousSafe) ==
  LET want == Verdict(before, fact)
  IN ObservedStepMatches(previousSafe, fact.outcome, want, after, Expected(before, fact, want))

\* Any fact can supply a step from its recorded start. A prime marks the result.
ApplyCommand ==
  \E index \in AllocFactsIndices :
    LET fact == AllocFactsAt(index)
        post == After(fact)
    IN /\ state = Before(fact)
       /\ state' := post
       /\ safeSoFar' := StepPasses(state, fact, post, safeSoFar)

\* Check the initial state and every step from a safe state. A command
\* must preserve the laws. The model also permits a step without a change.
Safety ==
  /\ safeSoFar = TRUE
  /\ ValidAllocations(state)
  /\ FactDomain

Next ==
  ApplyCommand \/ UNCHANGED <<state, safeSoFar>>
=================================================================================
