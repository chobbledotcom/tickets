------------------------- MODULE StockAllocations -------------------------
\* Two bookings need the same tent. Staff can reserve it for one booking
\* and cancel that reservation. Neither action takes the tent off the shelf.
EXTENDS Apalache, Integers, ModelRules, StockAllocationsData

\* scripts/verify-models/stock-allocations.ts runs changeReservation and
\* transitionStockItem. It also asks the database to set the first booking's
\* quantity to zero. It reads the item, booking and all reservation rows
\* before and after each attempt. Active sums reserved units. Owner zero
\* means no active reservation. This sample has one unit per reservation.
\* A retry carries the first form's revision. A second request for the same
\* unit has a current revision. It must fail on availability alone.
\* These are serial observations for one undated unit. They do not prove
\* lock order, date arithmetic, permissions, or progress. Separate tests
\* exercise concurrent requests and overlapping dates through the forms.
VARIABLES
  \* The booking that can release the tent, or zero if it is free.
  \* @type: Int;
  owner,
  \* The item revision that the next form must match.
  \* @type: Int;
  version,
  \* A failure in an earlier observation must remain visible.
  \* @type: Bool;
  intact

\* Every reserve or cancel changes the version once. A completed pair
\* also leaves a cancelled row. There can be at most one unpaired reserve.
\* @type: (Int) => Int;
ClaimCount(who) == IF who = 0 THEN 0 ELSE 1

\* Check every source row, including one that no legal step can select.
Sources ==
  /\ TwoBookingSample(CommandFacts)
  /\ \A f \in CommandFacts :
       /\ f.beforeOwner \in {0, 1, 2}
       /\ f.beforeActive = ClaimCount(f.beforeOwner)
       /\ f.beforeCancelled >= 0
       /\ f.beforeRevision = 1 + 2 * f.beforeCancelled + f.beforeActive
       /\ f.beforeQuantity = 1 /\ f.beforeStatus = "available"
       /\ f.beforeTickets = 1
       /\ f.action \in {"reserve", "cancel", "checkout", "zero", "retry"}
       /\ (f.action = "checkout" => f.beforeOwner /= 0)
       /\ (f.action = "retry" => f.beforeRevision > 1)
       /\ (f.action = "zero" => f.booking = 1)

\* A direct checkout in this sample always faces a reservation. A retry
\* never has a current version. Both must fail.
\* @type: ($commandFactsFact) => Bool;
Allowed(f) ==
  \/ f.action = "reserve" /\ f.beforeOwner = 0
  \/ f.action = "cancel" /\ f.beforeOwner = f.booking
  \/ f.action = "zero" /\ f.beforeOwner /= f.booking

\* @type: ($commandFactsFact) => Int;
NextBooking(f) ==
  CASE Allowed(f) /\ f.action = "reserve" -> f.booking
    [] Allowed(f) /\ f.action = "cancel" -> 0
    [] OTHER -> f.beforeOwner

\* Inspect the stored result separately from the answer. No refusal can
\* consume a version, a ticket or the tent itself.
\* @type: ($commandFactsFact) => Bool;
Preserved(f) ==
  /\ f.outcome = (IF Allowed(f) THEN "written" ELSE "refused")
  /\ f.afterOwner = NextBooking(f)
  /\ f.afterActive = ClaimCount(f.afterOwner)
  /\ f.afterStatus = "available" /\ f.afterQuantity = 1
  /\ f.afterTickets = (IF Allowed(f) /\ f.action = "zero" THEN 0 ELSE 1)
  /\ f.afterCancelled = f.beforeCancelled + (IF Allowed(f) /\ f.action = "cancel" THEN 1 ELSE 0)
  /\ f.afterRevision = f.beforeRevision + (IF NextBooking(f) /= f.beforeOwner THEN 1 ELSE 0)

\* A new unit has no owner. Its first form has revision one.
Init ==
  /\ owner := 0
  /\ version := 1
  /\ intact := TRUE

\* Choose any matching observation. Apply the actual result even on failure.
Observe ==
  \E f \in CommandFacts :
    /\ f.beforeOwner = owner /\ f.beforeRevision = version
    /\ owner' := f.afterOwner
    /\ version' := f.afterRevision
    /\ intact' := ChecksStillPass(intact, Preserved(f))

Next == Observe \/ UNCHANGED <<owner, version, intact>>

\* Check the initial state and any step from a state that meets this law.
Safety ==
  /\ owner \in {0, 1, 2}
  /\ version \in 1..5
  /\ intact = TRUE
  /\ Sources
=============================================================================
