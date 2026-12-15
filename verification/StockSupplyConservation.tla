---------------------- MODULE StockSupplyConservation ----------------------
\* Physical warehouse stock cannot be counted twice across a pool and its
\* individual items, forecast shortages must agree with the allocation engine,
\* the Attendee Stock tab must agree with the forecast on kits and refunds,
\* location capacity must subtract physically checked-out bulk stock, and
\* alerts on undated active allocations must stay visible in the total count.
EXTENDS Apalache, Integers, StockSupplyConservationData

\* scripts/verify-models/stock-supply-conservation.ts produces SupplyFacts by
\* running computeStockForecast, bookingRequirementsOf, creditBookingAllocations,
\* checkNewAllocationForItem, and locationCapacities across eight concrete
\* scenarios: shared pool/direct demand, held direct item, saturated pool,
\* maintenance member, bulk physical checkout vs future reservation, undated
\* out-of-service alert, refunded booking parity, and kit accessory parity.
\* Observed: pure production outputs for each scenario.
\* Assumed: each scenario represents one consistent snapshot on the forecast day.
\* The model covers two pooled unit items, one standalone bulk item, and one
\* forecast day. It does not check SQL locking, HTTP parsing, or multi-day loops.
VARIABLES
  \* Index of the scenario fact currently verified by the abstract walk.
  \* @type: Int;
  scenarioCursor

\* @type: (Int) => Int;
NonNegative(n) == IF n > 0 THEN n ELSE 0

\* Pooled items partitioned across item-level and pool-level rows never exceed
\* physical usable capacity, and conserve it exactly whenever the pool is shown.
\* @type: ($supplyFactsFact) => Bool;
SupplyConserved(f) ==
  /\ f.itemSupply >= 0 /\ f.poolSupply >= 0
  /\ f.itemSupply + f.poolSupply <= f.physicalUsable
  /\ (f.poolDemanded => f.itemSupply + f.poolSupply = f.physicalUsable)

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

CursorInBounds == scenarioCursor \in 0..SupplyScenarioCount

Safety ==
  /\ CursorInBounds
  /\ SupplyScenarioCount > 0
  /\ \A f \in SupplyFacts : ScenarioHolds(f)

Init == scenarioCursor := 0

AdvanceCursor ==
  /\ scenarioCursor < SupplyScenarioCount
  /\ scenarioCursor' := scenarioCursor + 1

Next == AdvanceCursor \/ UNCHANGED scenarioCursor
=============================================================================
