---------------------------- MODULE StockListingLinks ----------------------------
\* A listing is something a customer can book. A stock item is something
\* that the warehouse supplies. A link says how many units of one item a
\* booking for one listing needs. For example, both listings can need the
\* same tent. A change from one tent to two for X must not also change Y.
EXTENDS Apalache, Integers, ModelRules, StockListingLinksData

\* stockListingData in scripts/verify-models/stock-listing-links.ts supplies
\* LinkFacts. It runs attachStockItemListing, updateStockItemListing and
\* listingLinkOps.detach. It also runs stockItemWrites.update,
\* transitionStockItem, deleteStockItem and performListingDelete.
\* Observed: the result and the stored items, listings and pair quantities
\* before and after one command. The stock refusal of a listing delete is
\* called has_stock. The expected result below uses no production guard.
\* Assumed: each transaction finishes before the next command starts.
\* The model describes possible orders of the observed commands, not a
\* programme that runs them in one order. It covers two items, two listings
\* and link quantities one and two. It does not check stale pages, other
\* item statuses, kits, HTTP responses, database locks or eventual progress.
VARIABLES
  \* Item 1 is A. Bulk means a stock row can supply several units. Unit means
  \* the row represents one unit. Retired means out of use, absent no row.
  \* @type: Str;
  itemA,
  \* Item 2 is B. Two items can share one listing.
  \* @type: Str;
  itemB,
  \* Whether listing 1 (X) exists.
  \* @type: Bool;
  listingX,
  \* Whether listing 2 (Y) exists. One item can supply both listings.
  \* @type: Bool;
  listingY,
  \* Units of A per booking for X. Zero means that the pair has no row.
  \* @type: Int;
  unitsAX,
  \* Units of A per booking for Y, or zero for no row.
  \* @type: Int;
  unitsAY,
  \* Units of B per booking for X, or zero for no row.
  \* @type: Int;
  unitsBX,
  \* Units of B per booking for Y, or zero for no row.
  \* @type: Int;
  unitsBY,
  \* Model evidence, not a stored value. One failed check keeps it false.
  \* @type: Bool;
  safeSoFar

\* == defines a rule. These numbers identify rows, not counts. Item 1 and
\* listing 1 are separate rows. Each pair below has an item first.
Ids == {1, 2}
ItemStates == {"bulk", "unit", "retired", "absent"}

\* Keep both endpoints and all four quantities together. Do not infer the
\* stored result from the command or from a total across several rows.
\* @typeAlias: stockLinks = { a: Str, b: Str, x: Bool, y: Bool, ax: Int, ay: Int, bx: Int, by: Int };
\* @type: (Str, Str, Bool, Bool, Int, Int, Int, Int) => $stockLinks;
Snapshot(a, b, x, y, ax, ay, bx, by) ==
  [a |-> a, b |-> b, x |-> x, y |-> y, ax |-> ax, ay |-> ay, bx |-> bx, by |-> by]

\* @type: ($linkFactsFact) => $stockLinks;
Before(f) == Snapshot(f.beforeA, f.beforeB, f.beforeX, f.beforeY,
                      f.beforeAX, f.beforeAY, f.beforeBX, f.beforeBY)
\* @type: ($linkFactsFact) => $stockLinks;
After(f) == Snapshot(f.afterA, f.afterB, f.afterX, f.afterY,
                     f.afterAX, f.afterAY, f.afterBX, f.afterBY)
Current == Snapshot(itemA, itemB, listingX, listingY, unitsAX, unitsAY, unitsBX, unitsBY)

\* Read the row with this identity. Each caller supplies 1 or 2.
\* @type: (Int, a, a) => a;
Row(id, first, second) == IF id = 1 THEN first ELSE second
\* @type: ($stockLinks, Int, Int) => Int;
Units(s, i, j) == Row(i, Row(j, s.ax, s.ay), Row(j, s.bx, s.by))

\* A link needs a live item and an existing listing. A unit item can supply
\* only one unit. A retired or deleted item cannot retain even one link.
\* @type: ($stockLinks) => Bool;
ValidLinks(s) ==
  \A i, j \in Ids :
    LET n == Units(s, i, j)
        item == Row(i, s.a, s.b)
    IN /\ n \in 0..2
       /\ (n > 0 => /\ Row(j, s.x, s.y)
                    /\ item \in {"bulk", "unit"}
                    /\ (item = "unit" => n = 1))

\* Link commands name both rows. Item commands name only an item. The delete
\* of a listing starts with a loaded listing. Zero marks an unused input.
\* @type: ($stockLinks, $linkFactsFact) => Bool;
CommandInScope(s, f) ==
  CASE f.action \in {"attach", "update", "detach"} ->
         /\ f.item \in Ids /\ f.listing \in Ids
         /\ (IF f.action = "detach" THEN f.quantity = 0 ELSE f.quantity \in 1..2)
    [] f.action \in {"retire", "setUnit", "setBulk", "deleteItem"} ->
         /\ f.item \in Ids /\ f.listing = 0 /\ f.quantity = 0
    [] f.action = "deleteListing" ->
         /\ f.item = 0 /\ f.listing \in Ids /\ f.quantity = 0 /\ Row(f.listing, s.x, s.y)
    [] OTHER -> FALSE

\* Check the start of every observation. An invalid source state must fail
\* here, not disappear because no safe model state can select it.
FactDomain ==
  /\ LinkFactsCount > 0
  /\ \A f \in LinkFacts :
       LET s == Before(f) IN
       /\ s.a \in ItemStates /\ s.b \in ItemStates
       /\ ValidLinks(s) /\ CommandInScope(s, f)

\* An attach needs both rows and a new pair. An update or detach needs the
\* exact pair already. A duplicate has priority over the new quantity.
\* @type: ($stockLinks, $linkFactsFact, Str) => Str;
LinkVerdict(s, f, item) ==
  LET linked == Units(s, f.item, f.listing) > 0
      attach == f.action = "attach"
  IN IF attach /\ item = "absent" THEN "notFound"
     ELSE IF attach /\ ~Row(f.listing, s.x, s.y) THEN "listing_missing"
     ELSE IF attach /\ linked THEN "listing_already_attached"
     ELSE IF attach /\ item = "retired" THEN "item_retired"
     ELSE IF ~attach /\ ~linked THEN "notFound"
     ELSE IF item = "unit" /\ f.quantity > 1 THEN "listing_quantity_unit"
     ELSE "written"

\* A multi-unit link to either listing blocks a switch to unit. Any link
\* blocks retirement. Only a retired item can be deleted.
\* @type: ($stockLinks, $linkFactsFact, Str) => Str;
ItemVerdict(s, f, item) ==
  IF item = "absent" THEN "notFound"
     ELSE IF f.action = "retire" /\ item = "retired" THEN "refused"
     ELSE IF f.action = "retire" /\ (\E j \in Ids : Units(s, f.item, j) > 0)
          THEN "has_listing_links"
     ELSE IF f.action = "setUnit" /\ (\E j \in Ids : Units(s, f.item, j) > 1)
          THEN "listing_quantity_unit"
     ELSE IF f.action = "deleteItem" /\ item /= "retired" THEN "not_retired"
     ELSE "written"

\* A link from either item blocks deletion of the listing that it names.
\* A link to the other listing does not block it.
\* @type: ($stockLinks, $linkFactsFact) => Str;
Verdict(s, f) ==
  IF f.action = "deleteListing" THEN
    IF \E i \in Ids : Units(s, i, f.listing) > 0 THEN "has_stock" ELSE "written"
  ELSE LET item == Row(f.item, s.a, s.b)
       IN IF f.action \in {"attach", "update", "detach"} THEN LinkVerdict(s, f, item)
          ELSE ItemVerdict(s, f, item)

\* A written item command changes only its own row. Tracking mode does not
\* make a retired item available again. A listing can leave only by delete.
\* @type: (Int, Str, $linkFactsFact) => Str;
WrittenItem(i, item, f) ==
  IF i /= f.item THEN item
  ELSE CASE f.action = "retire" -> "retired"
         [] f.action = "deleteItem" -> "absent"
         [] f.action = "setUnit" /\ item /= "retired" -> "unit"
         [] f.action = "setBulk" /\ item /= "retired" -> "bulk"
         [] OTHER -> item

\* A written attach or update sets the requested quantity on exactly one
\* pair. A detach clears only that pair. Endpoint commands keep all pairs.
\* @type: ($stockLinks, $linkFactsFact, Int, Int) => Int;
WrittenUnits(s, f, i, j) ==
  IF i = f.item /\ j = f.listing THEN
    IF f.action = "detach" THEN 0 ELSE f.quantity
  ELSE Units(s, i, j)

\* A refusal keeps the entire snapshot. For a write, derive all eight
\* fields from the command and its start, never from its reported result.
\* @type: ($stockLinks, $linkFactsFact, Str) => $stockLinks;
Expected(s, f, verdict) ==
  IF verdict /= "written" THEN s
  ELSE Snapshot(WrittenItem(1, s.a, f), WrittenItem(2, s.b, f),
                s.x /\ ~(f.action = "deleteListing" /\ f.listing = 1),
                s.y /\ ~(f.action = "deleteListing" /\ f.listing = 2),
                WrittenUnits(s, f, 1, 1), WrittenUnits(s, f, 1, 2),
                WrittenUnits(s, f, 2, 1), WrittenUnits(s, f, 2, 2))

\* Start after creation: A is bulk, B is one unit, and X and Y exist.
Init ==
  /\ itemA := "bulk" /\ itemB := "unit"
  /\ listingX := TRUE /\ listingY := TRUE
  /\ unitsAX := 0 /\ unitsAY := 0 /\ unitsBX := 0 /\ unitsBY := 0
  /\ safeSoFar := TRUE

\* \E permits any fact whose whole before snapshot matches, not just the
\* first fact. A prime names a value after the step. Apply even a bad result.
ApplyCommand ==
  \E index \in LinkFactsIndices :
    LET f == LinkFactsAt(index)
        result == After(f)
        verdict == Verdict(Current, f)
    IN /\ Current = Before(f)
       /\ itemA' := result.a /\ itemB' := result.b
       /\ listingX' := result.x /\ listingY' := result.y
       /\ unitsAX' := result.ax /\ unitsAY' := result.ay
       /\ unitsBX' := result.bx /\ unitsBY' := result.by
       /\ safeSoFar' := ChecksStillPass(safeSoFar,
              f.outcome = verdict /\ result = Expected(Current, f, verdict))

\* Check the start, then a step from any safe state, not only the start.
\* The three step controls change the wrong pair, clear a second pair, or
\* leave a link on a retired item. Each fault must yield an unsafe state.
Safety ==
  /\ itemA \in ItemStates /\ itemB \in ItemStates
  /\ listingX \in BOOLEAN /\ listingY \in BOOLEAN
  /\ unitsAX \in 0..2 /\ unitsAY \in 0..2 /\ unitsBX \in 0..2 /\ unitsBY \in 0..2
  /\ safeSoFar = TRUE /\ ValidLinks(Current) /\ FactDomain

\* An operator need not send a command. An idle step keeps every value.
Next == ApplyCommand \/ UNCHANGED <<itemA, itemB, listingX, listingY,
                                    unitsAX, unitsAY, unitsBX, unitsBY, safeSoFar>>
=================================================================================
