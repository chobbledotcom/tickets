-------------------------- MODULE StockLocationCommands --------------------------
\* A stock location is one place that holds stock, such as a site or a bin.
\* A location can hold other locations. The model calls each of them a child.
\* A location has a status: In use (active), Full, In quarantine, Under
\* maintenance, or Retired. It also has a revision. The revision is a number
\* that each change of the row increases by one. An operator sends a command
\* with the revision that the page showed. A command is a status event, a
\* save of the form, or a delete.
\*
\* The bad outcomes are these:
\* - An old page changes a location that another operator changed first. For
\*   example, an operator reads a Full bin to open it again. Another operator
\*   puts the bin in quarantine. The old command must not clear the quarantine.
\* - A status moves in a way that the table of moves does not permit.
\* - A retired location holds a child or stock, or leaves Retired.
\* - A delete removes a location that is not retired.
\* - A command for a deleted location writes, or gives a server error.
\*
\* == defines a named rule, not an assignment. A prime names the value after a
\* step. The checker explores every permitted order of steps, not one workflow.
EXTENDS Apalache, Integers, StockCommandRules, StockLocationCommandsData

\* scripts/verify-models/stock-location-commands.ts supplies CommandFacts. It
\* runs the production commands on the production schema:
\* transitionStockLocation and deleteStockLocation for a status event and a
\* delete, stockLocationWrites for a save and for a child that arrives, and
\* stockItemWrites.create and deleteStockItem for stock. One stock item is one
\* recorded thing in this example. Two rows let one leave while another stays.
\* Observed: each fact holds the verdict of one command, and the status, the
\* revision, the presence of a child, and the count of stock rows that the
\* database held before and after it. Absent and revision zero denote a row
\* that does not exist. Request revision zero denotes a command without a revision.
\* Expected: the rules below. They read no production table or guard.
\* Assumed: one write transaction completes before the next one starts.
\* The facts cover each status with and without a child, each command with
\* the current revision and with an old one, and each command after a delete.
\* Stock facts cover zero to two rows in an In use location, and a putaway
\* after retirement or deletion. They do not cover moves of existing stock.
\* A save in the facts changes no field. The model does not prove the
\* database lock, the HTTP response, the page, or the paths of the tree.
VARIABLES
  \* The stored status of the location, or absent after a delete.
  \* @type: Str;
  status,
  \* TRUE while the location holds one child or more.
  \* @type: Bool;
  hasChild,
  \* The number of stock rows in this location.
  \* @type: Int;
  stock,
  \* Model evidence, not stored data. It stays FALSE after one unsafe fact.
  \* @type: Bool;
  safeSoFar

\* @type: Set(Str);
Statuses == {"active", "full", "quarantine", "maintenance", "retired"}
\* @type: Set(Str);
Events == {"mark_full", "reopen", "quarantine", "start_maintenance", "retire"}

\* \in checks membership. /\ connects conditions that must all hold.
TypeOK ==
  /\ status \in Statuses \union {"absent"}
  /\ hasChild \in BOOLEAN
  /\ stock \in 0..2
  /\ safeSoFar \in BOOLEAN

\* Each permitted move as source status, event, and target status. This table
\* is the expectation of the model. It is not read from the production table.
\* Retired is the source of no move.
\* @type: Set(<<Str, Str, Str>>);
Moves == {
  <<"active", "mark_full", "full">>,
  <<"active", "quarantine", "quarantine">>,
  <<"active", "start_maintenance", "maintenance">>,
  <<"active", "retire", "retired">>,
  <<"full", "reopen", "active">>,
  <<"full", "quarantine", "quarantine">>,
  <<"full", "start_maintenance", "maintenance">>,
  <<"quarantine", "reopen", "active">>,
  <<"quarantine", "start_maintenance", "maintenance">>,
  <<"quarantine", "retire", "retired">>,
  <<"maintenance", "reopen", "active">>,
  <<"maintenance", "quarantine", "quarantine">>,
  <<"maintenance", "retire", "retired">>
}

\* The verdict of the rules of a location, for a command that the shared
\* refusals pass.
\* @type: ($commandFactsFact) => Str;
OwnVerdict(fact) ==
  IF fact.action = "retire" /\ (fact.beforeChild \/ fact.beforeStock > 0)
  THEN "not_empty"
  ELSE IF fact.action \in {"add_child", "move_in"} /\
          fact.beforeStatus = "retired"
  THEN "parent_closed"
  ELSE "written"

\* The verdict that each command must get. Stock that arrives reads only the
\* status of the location. Each other command meets the shared refusals
\* first, and then the rules of a location: contents block retirement, and a
\* retired location takes no child.
\* @type: ($commandFactsFact) => Str;
ExpectedOutcome(fact) ==
  IF fact.action = "putaway"
  THEN CASE fact.beforeStatus = "active" -> "written"
         [] fact.beforeStatus = "absent" -> "location_missing"
         [] OTHER -> "location_closed"
  ELSE VerdictOf(Moves, Events, fact, OwnVerdict(fact))

\* What a written command must leave in the contents of the location. Only
\* a command for a child changes the child state, and only a command for
\* stock changes the count of stock. A command for the contents keeps the
\* revision of the location.
\* @type: ($commandFactsFact) => Bool;
WrittenContents(fact) ==
  /\ fact.afterChild =
       CASE fact.action \in {"add_child", "move_in"} -> TRUE
         [] fact.action \in {"remove_child", "delete"} -> FALSE
         [] OTHER -> fact.beforeChild
  /\ fact.afterStock =
       CASE fact.action = "putaway" -> fact.beforeStock + 1
         [] fact.action = "remove_item" -> fact.beforeStock - 1
         [] OTHER -> fact.beforeStock
  /\ (fact.action \notin RevisionCommands(Events) \union {"delete"} =>
      fact.afterRevision = fact.beforeRevision)

\* A command that wrote nothing leaves the contents as they were.
\* @type: ($commandFactsFact) => Bool;
KeptContents(fact) ==
  /\ fact.afterStock = fact.beforeStock
  /\ fact.afterChild = fact.beforeChild

\* One fact is safe when the location got the expected verdict, and the row
\* and the contents hold what that verdict requires.
\* @type: ($commandFactsFact) => Bool;
SafeCommand(fact) ==
  SafeRowCommand(
    Moves, Events, fact,
    ExpectedOutcome(fact),
    WrittenContents(fact),
    KeptContents(fact))

\* Start at a new location: In use, with no child.
Init ==
  /\ hasChild := FALSE
  /\ stock := 0
  /\ StartRow(status, safeSoFar, "active")

\* Any operator sends any command. The step selects one observed fact for the
\* current status and child state, not only the first. It selects the fact
\* by its place in the list, which keeps the work of the checker small.
\* Facts with an old
\* request revision are in the choice, so an old page can send at any time.
\* The step applies the fact without a check that the fact is safe.
ApplyCommand ==
  \E index \in CommandFactsIndices:
    LET fact == CommandFactsAt(index) IN
    /\ fact.beforeStock = stock
    /\ stock' := fact.afterStock
    /\ ApplyFlaggedRow(
         status, hasChild, safeSoFar, fact,
         fact.beforeChild, fact.afterChild, SafeCommand(fact))

\* A retired or deleted location holds neither a child nor stock.
NoContentsWhenClosed ==
  status \in {"retired", "absent"} => ~hasChild /\ stock = 0

\* The checker first checks Init. Then it takes one step from each state that
\* satisfies Safety, not only from the states that Init reaches. Together the
\* two checks cover every finite order of the observed commands.
Safety == TypeOK /\ safeSoFar /\ NoContentsWhenClosed

\* The last choice permits a step with no change. The model makes no claim
\* about how soon an operator sends a command or a request completes.
Next == ApplyCommand \/ UNCHANGED <<status, hasChild, stock, safeSoFar>>

=================================================================================
