---------------------- MODULE StockSupplyConservation ----------------------
\* Physical warehouse stock cannot be counted twice across a pool and its
\* individual items, forecast shortages must agree with the allocation engine,
\* the Attendee Stock tab must agree with the forecast on kits and refunds,
\* location capacity must subtract physically checked-out bulk stock, and
\* alerts on undated active allocations must stay visible in the total count.
EXTENDS Apalache, Integers, StockSupplyConservationData

\* scripts/verify-models/stock-supply-conservation.ts produces SupplyFacts by
\* running computeStockForecast, bookingRequirementsOf, creditBookingAllocations,
\* checkNewAllocationForItem, and locationCapacities across twelve concrete
\* scenarios: shared pool/direct demand, held direct item, saturated pool,
\* maintenance member, bulk physical checkout vs future reservation, undated
\* out-of-service alert, refunded booking parity, kit accessory parity, and
\* multi-day early and overdue custody with an independent site today.
\* Observed: pure production outputs for each scenario.
\* Assumed: each scenario represents one consistent snapshot on the observed day.
\* The model covers two pooled unit items, one standalone bulk item, and
\* adjacent days with independent today. It does not check SQL locking or HTTP.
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

\* Attendee Stock tab "still to assign" count always matches forecast unassigned,
\* and when no refunded/extra hold ties up stock beyond requirements, tab required
\* and allocated totals equal forecast needed and allocated totals.
\* @type: ($supplyFactsFact) => Bool;
TabMatchesForecast(f) ==
  /\ f.tabUnassigned = f.forecastUnassigned
  /\ (~f.hasExtraHold => f.tabRequired = f.forecastNeeded /\ f.tabAllocated = f.forecastAllocated)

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
  /\ BulkShelfConserved(f)
  /\ AlertsAccounted(f)

CursorInBounds == scenarioCursor \in 0..SupplyFactsCount

Safety ==
  /\ CursorInBounds
  /\ SupplyFactsCount > 0
  /\ \A f \in SupplyFacts : ScenarioHolds(f)

Init == scenarioCursor := 0

AdvanceCursor ==
  /\ scenarioCursor < SupplyFactsCount
  /\ scenarioCursor' := scenarioCursor + 1

Next == AdvanceCursor \/ UNCHANGED scenarioCursor
=============================================================================
