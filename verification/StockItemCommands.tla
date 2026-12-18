---------------------------- MODULE StockItemCommands ----------------------------
\* A stock item is one thing that the warehouse records, such as a tent.
\* An item has a status: Available, Reserved, Checked out, In transit, Under
\* maintenance, Damaged, Missing, or Retired. It also has a revision. The
\* revision is a number that each change of the row increases by one. An
\* operator sends a command with the revision that the page showed. A command
\* is a status event, a save of the form, a move, or a delete. A move is a
\* save that names another location.
\* An item also has a history. The history is a list of rows. The first row
\* records that the item arrived. Each later row records one status change,
\* with the status before it and the status after it, or one move, with the
\* location before it and the location after it.
\*
\* The bad outcomes are these:
\* - An old page changes an item that another operator changed first. For
\*   example, an operator reads a Missing tent to check it in. Another
\*   operator saves the tent. The old Check in command must not write.
\* - A status moves in a way that the table of moves does not permit. For
\*   example, a Retired tent becomes Available again.
\* - A status changes and the history gets no row, or the row names other
\*   statuses.
\* - An item that is not in the warehouse moves. For example, a tent that is
\*   checked out goes to another shelf.
\* - An item moves and the history gets no row, or the row names other
\*   locations.
\* - A delete removes an item that is not retired, or leaves its history.
\* - An item retires while it still has kit links, or a retired item accepts a
\*   kit link.
\* - A command for a deleted item writes, or gives a server error.
\*
\* verification/StockCommandRules.tla holds the rules that this model shares
\* with the model of a stock location, and it explains the notation. The
\* checker explores every permitted order of steps, not one workflow.
EXTENDS Apalache, Integers, StockCommandRules, StockItemCommandsData

\* scripts/verify-models/stock/item-commands.ts supplies CommandFacts. It runs
\* the production commands on the production schema: transitionStockItem for
\* a status event, stockItemWrites.update for a save and for a move, and
\* deleteStockItem for a delete.
\* The producer reserves items through allocateStockToBooking. An operator
\* cannot reserve or release an item through a status event.
\* Observed: each fact holds the verdict of one command, and the status, the
\* revision, and the count of history rows that the database held before and
\* after it. It also holds the location of the item, and the kind, the two
\* statuses, and the two locations of the newest history row, on each side
\* of the command. A location is its path. Absent and revision zero denote
\* an item that does not exist.
\* None denotes a value that the newest row does not hold, or no row.
\* Request revision zero denotes a command without a revision.
\* Expected: the rules below. They read no production table or guard.
\* Assumed: one write transaction completes before the next one starts.
\* The facts cover each command against each status, with the current
\* revision and with an old one, and each command after a delete.
\* A save in the facts changes no field. A move in the facts names a second
\* location that is in use. The model does not prove the database lock, the
\* HTTP response, the page, or which locations take an item.
VARIABLES
  \* The stored status of the item, or absent after a delete.
  \* @type: Str;
  status,
  \* Whether the item holds a kit link.
  \* @type: Bool;
  linked,
  \* Model evidence, not stored data. It stays FALSE after one unsafe fact.
  \* @type: Bool;
  safeSoFar

\* @type: Set(Str);
Statuses == {
  "available", "reserved", "checked_out", "in_transit",
  "maintenance", "damaged", "missing", "retired"
}
\* @type: Set(Str);
Events == {
  "check_out", "check_in", "dispatch_transfer",
  "arrive", "start_maintenance", "finish_maintenance", "report_damaged",
  "report_missing", "retire"
}

TypeOK ==
  /\ status \in Statuses \union {"absent"}
  /\ linked \in BOOLEAN
  /\ safeSoFar \in BOOLEAN

\* Each permitted move of an item. This table is the expectation of the
\* model. It is not read from the production table. A Retired item takes no
\* event, so no move starts there.
\* @type: Set(<<Str, Str, Str>>);
Moves == {
  <<"available", "check_out", "checked_out">>,
  <<"available", "dispatch_transfer", "in_transit">>,
  <<"available", "start_maintenance", "maintenance">>,
  <<"available", "report_damaged", "damaged">>,
  <<"available", "report_missing", "missing">>,
  <<"available", "retire", "retired">>,
  <<"reserved", "check_out", "checked_out">>,
  <<"reserved", "dispatch_transfer", "in_transit">>,
  <<"reserved", "start_maintenance", "maintenance">>,
  <<"reserved", "report_damaged", "damaged">>,
  <<"reserved", "report_missing", "missing">>,
  <<"checked_out", "check_in", "available">>,
  <<"checked_out", "start_maintenance", "maintenance">>,
  <<"checked_out", "report_damaged", "damaged">>,
  <<"checked_out", "report_missing", "missing">>,
  <<"in_transit", "arrive", "available">>,
  <<"in_transit", "report_damaged", "damaged">>,
  <<"in_transit", "report_missing", "missing">>,
  <<"maintenance", "finish_maintenance", "available">>,
  <<"maintenance", "report_damaged", "damaged">>,
  <<"maintenance", "report_missing", "missing">>,
  <<"maintenance", "retire", "retired">>,
  <<"damaged", "start_maintenance", "maintenance">>,
  <<"damaged", "retire", "retired">>,
  <<"missing", "check_in", "available">>,
  <<"missing", "retire", "retired">>
}

\* The statuses of an item that is in the warehouse. Only such an item can
\* move. This set is the expectation of the model.
\* @type: Set(Str);
Movable == {"available", "reserved", "maintenance", "damaged"}

\* A command that leaves the location and the history as they were.
\* @type: ($commandFactsFact) => Bool;
UnchangedHistory(fact) ==
  /\ fact.afterLocation = fact.beforeLocation
  /\ fact.afterRows = fact.beforeRows
  /\ fact.afterNewestKind = fact.beforeNewestKind
  /\ fact.afterNewestFromLocation = fact.beforeNewestFromLocation
  /\ fact.afterNewestToLocation = fact.beforeNewestToLocation
  /\ fact.afterNewestFrom = fact.beforeNewestFrom
  /\ fact.afterNewestTo = fact.beforeNewestTo

\* A command that wrote nothing leaves the item, its kit links, and its history
\* as they were.
\* @type: ($commandFactsFact) => Bool;
KeptHistory(fact) ==
  /\ UnchangedHistory(fact)
  /\ fact.afterLinked = fact.beforeLinked

\* What a written command must leave in the history and kit links. A status
\* event adds one status row. A move adds one move row. A save changes neither.
\* Attach and detach toggle the kit link and keep the revision and history.
\* A delete removes each history row and leaves no kit link.
\* @type: ($commandFactsFact) => Bool;
WrittenHistory(fact) ==
  /\ (fact.action \in Events =>
      /\ fact.afterRows = fact.beforeRows + 1
      /\ fact.afterNewestKind = "status_change"
      /\ fact.afterNewestFrom = fact.beforeStatus
      /\ fact.afterNewestTo = fact.afterStatus
      /\ fact.afterNewestFromLocation = "none"
      /\ fact.afterNewestToLocation = "none")
  /\ (fact.action = "move" =>
      /\ fact.afterLocation /= fact.beforeLocation
      /\ fact.afterRows = fact.beforeRows + 1
      /\ fact.afterNewestKind = "move"
      /\ fact.afterNewestFrom = fact.beforeStatus
      /\ fact.afterNewestTo = fact.beforeStatus
      /\ fact.afterNewestFromLocation = fact.beforeLocation
      /\ fact.afterNewestToLocation = fact.afterLocation)
  /\ (fact.action \in {"save", "attach", "detach"} => UnchangedHistory(fact))
  /\ (fact.action \in {"attach", "detach"} =>
      fact.afterRevision = fact.beforeRevision)
  /\ (fact.action = "delete" =>
      /\ fact.afterRows = 0
      /\ fact.afterLocation = "none")
  /\ (fact.action \notin {"move", "delete"} =>
      fact.afterLocation = fact.beforeLocation)
  /\ fact.afterLinked =
       CASE fact.action = "attach" -> TRUE
         [] fact.action \in {"detach", "delete"} -> FALSE
         [] OTHER -> fact.beforeLinked

\* The verdict of the rules of an item. A move of an item that is not in the
\* warehouse is refused. Retiring a linked item is refused. Attaching to a
\* retired item or duplicating a link is refused.
\* @type: ($commandFactsFact) => Str;
OwnVerdict(fact) ==
  IF fact.action = "move" /\ fact.beforeStatus \notin Movable
  THEN "not_movable"
  ELSE IF fact.beforeStatus = "reserved" /\ fact.action \in {"check_out", "dispatch_transfer"}
  THEN "has_active_allocations"
  ELSE IF fact.action = "retire" /\ fact.beforeLinked
  THEN "has_kit_links"
  ELSE IF fact.action = "attach" /\ fact.beforeStatus = "retired"
  THEN "parent_retired"
  ELSE IF fact.action = "attach" /\ fact.beforeLinked
  THEN "accessory_already_attached"
  ELSE "written"

\* One fact is safe when the item got the expected verdict, and the row and
\* the history hold what that verdict requires. The shared refusals come
\* before the rule of the item.
\* @type: ($commandFactsFact) => Bool;
SafeCommand(fact) ==
  SafeRowCommand(
    Moves, Events, fact,
    VerdictOf(Moves, Events, fact, OwnVerdict(fact)),
    WrittenHistory(fact),
    KeptHistory(fact))

\* The model starts at a new item, which is Available and has no kit link.
Init ==
  /\ linked := FALSE
  /\ StartRow(status, safeSoFar, "available")

\* An operator sends one command. The step can select each observed fact
\* whose status and link state match the current state. A fact with an old
\* request revision is one of the choices, so an old page can send at any
\* time. The step applies the fact, safe or not, and remembers an unsafe one.
ApplyCommand ==
  \E index \in CommandFactsIndices:
    LET fact == CommandFactsAt(index) IN
    ApplyFlaggedRow(
      status, linked, safeSoFar, fact,
      fact.beforeLinked, fact.afterLinked, SafeCommand(fact))

\* The claim: no order of the observed commands reaches an unsafe fact. The
\* checker checks Init first. Then it takes one step from each state that
\* satisfies Safety, which covers the states that Init does not reach.
Safety == TypeOK /\ safeSoFar

\* An item can also stay as it is. The model does not say when an operator
\* sends a command.
Next == ApplyCommand \/ UNCHANGED <<status, linked, safeSoFar>>

=================================================================================
