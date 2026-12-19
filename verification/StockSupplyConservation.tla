---------------------- MODULE StockSupplyConservation ----------------------
\* A warehouse item is one unit or one batch of identical units. A hold sets
\* units aside for one person. It does not remove units from stock.
\* If Ada has a hold on two cables, Ben cannot also claim those cables.
\* Both cables must stay on hand. A hold ends on release or after its last day.
EXTENDS Apalache, Integers, ModelRules, StockSupplyConservationData

\* scripts/verify-models/stock-supply.ts supplies CommandFacts. It runs
\* createStockHold and releaseStockHold on the production schema. A claim
\* or release returns written on success, or the error of the command.
\* The two clock steps report holdState for the hold from the previous read.
\* Observed: freeStockQuantity tests the item and the total on hold. Each read
\* returns the item and all live rows from liveHoldsQuery. The producer sums
\* their quantities, counts the rows and joins the names. No name means no row.
\* Expected: the independent rules below. A revision is the version of the
\* item, not of the hold. A new item is Available at revision one.
\* Assumed: each transaction ends before the next starts. The clock moves
\* by one local day at each clock step. The model joins observations by
\* quantity and live person, not by request key, row id or calendar date.
\* It does not check locks, concurrent HTTP requests, retries or other item
\* statuses. It has no allocation, transfer or promise of eventual release.
\* The model describes possible states, not a program in execution order.
VARIABLES
  \* The number of units on hand for this item. A hold cannot change it.
  \* @type: Int;
  onHand,
  \* The names on live holds in alphabetical order, or no name for no hold.
  \* @type: Str;
  owner,
  \* The total units of all live holds on this item.
  \* @type: Int;
  held,
  \* Model evidence, not a stored flag. A later success cannot erase a failure.
  \* @type: Bool;
  safeSoFar

\* == defines a rule. The samples cover an empty batch, a single unit,
\* a pair, five cables and the largest batch. Ada and Ben can share the five.
Capacities == {0, 1, 2, 5, 1000000}
People == {"Ada", "Ben", "Cara"}

\* In the five-cable example Ada holds two and Ben holds one. All other
\* successful claims in these samples cover a whole item.
\* @type: (Int, Str, Int) => Bool;
Supply(units, person, claimed) ==
  CASE person = "" -> claimed = 0
    [] units = 5 -> (person = "Ada" /\ claimed = 2)
                  \/ (person = "Ben" /\ claimed = 1)
                  \/ (person = "Ada,Ben" /\ claimed = 3)
    [] OTHER -> person \in People /\ units > 0 /\ claimed = units

\* The sample has one hold per name.
\* @type: (Str) => Int;
HoldCount(names) == CASE names = "" -> 0 [] names = "Ada,Ben" -> 2 [] OTHER -> 1

\* Check every source, even one that no safe step can select. A release
\* and each clock step refer to the person with the current hold.
FactDomain ==
  /\ CommandFactsCount > 0
  /\ \A f \in CommandFacts :
       /\ f.capacity \in Capacities /\ f.name \in People
       /\ f.beforeQuantity = f.capacity
       /\ f.beforeStatus = "available" /\ f.beforeRevision = 1
       /\ f.requested > 0
       /\ f.eligible = (f.beforeHeld < f.capacity)
       /\ Supply(f.capacity, f.beforeOwner, f.beforeHeld)
       /\ f.beforeCount = HoldCount(f.beforeOwner)
       /\ f.action \in {"claim", "release", "lastDay", "expire"}
       /\ (f.action /= "claim" =>
            f.beforeOwner = f.name \/ (f.beforeOwner = "Ada,Ben" /\ f.name = "Ada"))

\* A claim must fit in the free count. A release writes a row. The clock
\* steps only read the row. The last day belongs to the hold.
\* @type: ($commandFactsFact) => Str;
Verdict(f) ==
  CASE f.action = "lastDay" -> "open"
    [] f.action = "expire" -> "expired"
    [] f.action = "claim" /\ f.requested + f.beforeHeld > f.capacity -> "hold_unavailable"
    [] OTHER -> "written"

\* A refusal keeps all names. In the shared batch, Ada claims first and
\* leaves first. Her release must leave the hold for Ben in place.
\* @type: ($commandFactsFact) => Str;
NextOwner(f) ==
  CASE f.action \in {"release", "expire"} ->
         IF f.beforeOwner = "Ada,Ben" THEN "Ben" ELSE ""
    [] f.action = "claim" /\ Verdict(f) = "written" ->
         IF f.beforeOwner = "" THEN f.name ELSE "Ada,Ben"
    [] OTHER -> f.beforeOwner

\* Compare the command result and the live rows separately. The item itself
\* must not lose units, change status or gain a revision.
\* @type: ($commandFactsFact) => Bool;
SafeCommand(f) ==
  /\ f.outcome = Verdict(f)
  /\ f.afterOwner = NextOwner(f)
  /\ f.afterCount = HoldCount(f.afterOwner)
  /\ f.afterHeld = CASE f.action = "claim" /\ Verdict(f) = "written" -> f.beforeHeld + f.requested
                     [] f.action \in {"release", "expire"} -> f.beforeHeld - f.requested
                     [] OTHER -> f.beforeHeld
  /\ f.afterQuantity = f.beforeQuantity
  /\ f.afterStatus = f.beforeStatus /\ f.afterRevision = f.beforeRevision

\* Start just after creation of any sample item, before its first hold.
Init ==
  /\ \E units \in Capacities : onHand := units
  /\ owner := ""
  /\ held := 0
  /\ safeSoFar := TRUE

\* The existential choice permits any matching observation, not just the
\* first one. A prime names the value after the step. Apply even a bad result.
Observe ==
  \E index \in CommandFactsIndices :
    LET f == CommandFactsAt(index) IN
    /\ f.capacity = onHand /\ f.beforeOwner = owner /\ f.beforeHeld = held
    /\ UNCHANGED onHand
    /\ owner' := f.afterOwner
    /\ held' := f.afterHeld
    /\ safeSoFar' := ChecksStillPass(safeSoFar, SafeCommand(f))

\* Check the initial states and one step from every state that satisfies
\* this law. Holds must fit within the supply. All units stay on hand.
Safety ==
  /\ onHand \in Capacities
  /\ owner \in (People \cup {"", "Ada,Ben"})
  /\ held \in (Capacities \cup {3})
  /\ 0 <= held /\ held <= onHand
  /\ safeSoFar = TRUE
  /\ Supply(onHand, owner, held)
  /\ FactDomain

\* A command or a clock step can occur. The warehouse can also stay idle.
Next == Observe \/ UNCHANGED <<onHand, owner, held, safeSoFar>>

=============================================================================
