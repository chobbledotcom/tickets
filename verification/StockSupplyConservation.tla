---------------------- MODULE StockSupplyConservation ----------------------
\* Physical warehouse stock cannot be counted twice across a pool and its
\* individual items, forecast shortages must agree with the allocation engine,
\* cross-order kit plans and proven shortages must agree with independent
\* small-domain enumeration, pure plan approval must reserve the whole group or
\* return the exact refusal code (`plan_changed` vs `invalid_plan`), the
\* Attendee Stock tab must agree with the forecast on single-order kits and
\* refunds, location capacity must subtract physically checked-out bulk stock,
\* and undated active alerts must stay counted.
EXTENDS Apalache, Integers, StockSupplyConservationData

\* scripts/verify-models/stock/supply-conservation.ts produces SupplyFacts
\* (from supply-observe.ts) and ApprovalFacts (from approval.ts) by running
\* computeStockForecast, bookingRequirementsOf, creditBookingAllocations,
\* checkNewAllocationForItem, locationCapacities, decidePlanApproval, and an
\* independent small-domain enumerator across eighteen supply scenarios and
\* five group-approval cases (valid reordered plan, omitted target order,
\* truncated review returning plan_changed, missing pick, and surplus pick).
\* Observed: pure production outputs for each scenario and approval request.
\* Assumed: each scenario represents one consistent snapshot on the observed day.
\* The model covers two pooled unit items, scarce shared bulk accessories,
\* adjacent days with independent today, and pure approval scope decisions. It
\* does not check SQL locking, SQL approval commits, or HTTP.
VARIABLES
  \* Index of the scenario fact currently verified by the abstract walk.
  \* @type: Int;
  scenarioCursor

\* @type: (Int) => Int;
NonNegative(n) == IF n > 0 THEN n ELSE 0

\* Usable pool stock on the observed day after subtracting early or overdue
\* physical loans covering that day outside their booked window.
\* @type: ($supplyFactsFact) => Int;
AvailablePhysical(f) == NonNegative(f.physicalUsable - f.extraCustodyHeld)

\* Pooled items partitioned across item-level and pool-level rows never exceed
\* available physical capacity, and conserve it exactly whenever the pool shows.
\* @type: ($supplyFactsFact) => Bool;
SupplyConserved(f) ==
  LET avail == AvailablePhysical(f)
  IN /\ f.itemSupply >= 0 /\ f.poolSupply >= 0
     /\ f.itemSupply + f.poolSupply <= avail
     /\ (f.poolDemanded => f.itemSupply + f.poolSupply = avail)

\* Forecast shortage matches needed minus supply, and spare supply agrees with
\* whether checkNewAllocationForItem accepts another assignment on that day.
\* @type: ($supplyFactsFact) => Bool;
ShortageMatchesEngine(f) ==
  /\ f.shortage = NonNegative(f.targetNeeded - f.targetSupply)
  /\ (f.checkEngine => ((f.targetSupply > f.targetAllocated) <=> f.engineCanAssign))

\* Attendee Stock tab totals match forecast on single-order views without an
\* unapproved cross-order pool suggestion.
\* @type: ($supplyFactsFact) => Bool;
TabMatchesForecast(f) ==
  f.checkTab =>
    /\ f.tabUnassigned = f.forecastUnassigned
    /\ (~f.hasExtraHold => f.tabRequired = f.forecastNeeded /\ f.tabAllocated = f.forecastAllocated)

\* Cross-order kit proposals respect per-item and per-day capacity and exact kit
\* arithmetic, proven shortages match independent small-domain enumeration, and
\* a search budget stop proves neither feasibility nor shortage.
\* @type: ($supplyFactsFact) => Bool;
PlanMatchesEnumeration(f) ==
  f.checkPlan =>
    /\ (f.planOutcome = "suggested" =>
         /\ f.enumFeasible
         /\ f.proposedSpkA >= 0 /\ f.proposedSpkA <= f.spkACap
         /\ f.proposedSpkB >= 0 /\ f.proposedSpkB <= f.spkBCap
         /\ f.proposedCables >= 0 /\ f.proposedCables <= f.cableCap
         /\ f.proposedSpkA + f.proposedSpkB = f.speakersNeeded
         /\ f.proposedCables = f.proposedSpkA * f.cablesPerA + f.proposedSpkB * f.cablesPerB
         /\ f.provenShort = 0)
    /\ (f.planOutcome = "short" =>
         /\ ~f.enumFeasible
         /\ f.provenShort > 0
         /\ f.provenShort = f.enumMinShort)
    /\ (f.planOutcome = "incompatible" =>
         /\ ~f.enumFeasible
         /\ f.provenShort = 0
         /\ f.enumMinShort = 0)
    /\ (f.planOutcome = "not_verified" =>
         /\ f.budgetLimited
         /\ f.proposedSpkA = 0 /\ f.proposedSpkB = 0 /\ f.proposedCables = 0
         /\ f.provenShort = 0)
    /\ (~f.budgetLimited => (f.planOutcome = "suggested" <=> f.enumFeasible))

\* In approval.ts, two orders each need one of three free speakers.
\* They share a date and a pool. The first order is always in the request.
\* The second must appear in both the review and the target list.
\* Picks count requested units. Units count the batch that decidePlanApproval
\* permits, not SQL writes. A truncated review must return plan_changed, while
\* incomplete targets or missing/surplus picks must return invalid_plan.
\* @type: ($approvalFactsFact) => Str;
ExpectedApprovalOutcome(f) ==
  IF f.reviewSecond /\ f.targetSecond /\ f.firstPicks = 1 /\ f.secondPicks = 1
  THEN "accepted"
  ELSE IF ~f.reviewSecond /\ ~f.targetSecond /\ f.firstPicks = 1 /\ f.secondPicks = 0
  THEN "plan_changed"
  ELSE "invalid_plan"

\* @type: ($approvalFactsFact) => Bool;
CompleteApproval(f) ==
  LET want == ExpectedApprovalOutcome(f)
  IN /\ f.outcome = want
     /\ (f.accepted <=> want = "accepted")
     /\ f.firstUnits = (IF f.accepted THEN 1 ELSE 0)
     /\ f.secondUnits = (IF f.accepted THEN 1 ELSE 0)

\* Physical on-hand bulk occupancy subtracts checked-out units only.
\* @type: ($supplyFactsFact) => Bool;
BulkShelfConserved(f) ==
  /\ f.onHandQty = NonNegative(f.bulkStoredQty - f.bulkCheckedOutQty)
  /\ f.onHandWeightG = f.onHandQty * BULK_UNIT_WEIGHT_G

\* Undated active holds with problems always surface in undatedAlerts and alertCount.
\* @type: ($supplyFactsFact) => Bool;
AlertsAccounted(f) ==
  /\ f.alertCount = f.dayAlertCount + f.undatedAlertCount
  /\ (f.undatedBadHold => f.undatedAlertCount >= 1)

\* @type: ($supplyFactsFact) => Bool;
ScenarioHolds(f) ==
  /\ SupplyConserved(f)
  /\ ShortageMatchesEngine(f)
  /\ TabMatchesForecast(f)
  /\ PlanMatchesEnumeration(f)
  /\ BulkShelfConserved(f)
  /\ AlertsAccounted(f)

CursorInBounds == scenarioCursor \in 0..SupplyFactsCount

Safety ==
  /\ CursorInBounds
  /\ SupplyFactsCount > 0
  /\ ApprovalFactsCount = 5
  /\ \A f \in ApprovalFacts : CompleteApproval(f)
  /\ \A f \in SupplyFacts : ScenarioHolds(f)

Init == scenarioCursor := 0

AdvanceCursor ==
  /\ scenarioCursor < SupplyFactsCount
  /\ scenarioCursor' := scenarioCursor + 1

Next == AdvanceCursor \/ UNCHANGED scenarioCursor
=============================================================================
