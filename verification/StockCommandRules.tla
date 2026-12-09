--------------------------- MODULE StockCommandRules ---------------------------
\* The warehouse holds stock records: a stock item, and a stock location that
\* holds items. Each record has a status and a revision. The revision is a
\* number that each change of the row increases by one. An operator sends a
\* command with the revision that the page showed. A command is a status
\* event, a save of the form, or a delete.
\* This module holds the rules that the command models of those records share.
\* A fact is the result of one production command, with the stored status and
\* revision before and after it. Absent and revision zero denote a row that
\* does not exist. A table of moves holds each permitted move as source
\* status, event, and target status.
\* This helper has no generated facts, Init, Next, or separate safety claim.
\* Each caller supplies its table of moves, its events, its facts, and the
\* rules of its own record.
\* Name == expression defines a rule, not an assignment. \in checks membership.
\* /\ connects conditions that must all hold. => means that the left condition
\* requires the right condition. \E means that one value or more satisfies
\* the condition.
EXTENDS Apalache, Integers

\* An event is permitted from a status when the table holds a move for the
\* pair. For example, a table with Retired as the source of no move permits
\* no event from Retired.
\* @type: (Set(<<Str, Str, Str>>), Str, Str) => Bool;
MovePermitted(moves, from, event) ==
  \E move \in moves: move[1] = from /\ move[2] = event

\* The commands that carry the revision of the page: each event, a save, and
\* a move. A move is a save of an item that names another location.
\* @type: (Set(Str)) => Set(Str);
RevisionCommands(events) == events \union {"save", "move"}

\* The refusal that each record gives before its own rules, or none. The
\* order is the order of the production checks. A missing row comes first,
\* then an old revision, then a move that the table does not hold. A delete
\* is refused until the row is Retired.
\* For example, a Check in from a page at revision 2 meets a row at
\* revision 3. The verdict is stale, whatever the table says.
\* @type: (Set(<<Str, Str, Str>>), Set(Str), { action: Str, beforeStatus: Str, beforeRevision: Int, requestRevision: Int, a }) => Str;
SharedRefusal(moves, events, fact) ==
  IF fact.beforeStatus = "absent"
  THEN "notFound"
  ELSE IF fact.action \in RevisionCommands(events) /\
          fact.requestRevision /= fact.beforeRevision
  THEN "stale"
  ELSE IF fact.action \in events /\
          ~MovePermitted(moves, fact.beforeStatus, fact.action)
  THEN "refused"
  ELSE IF fact.action = "delete" /\ fact.beforeStatus /= "retired"
  THEN "not_retired"
  ELSE "none"

\* What a written command must leave in the status and the revision of its
\* row. An event, a save, or a move adds one to the revision. An event moves the
\* status as the table says. A delete removes the row. Each other command
\* keeps the status.
\* @type: (Set(<<Str, Str, Str>>), Set(Str), { action: Str, beforeStatus: Str, afterStatus: Str, beforeRevision: Int, afterRevision: Int, a }) => Bool;
WrittenRow(moves, events, fact) ==
  /\ (fact.action \in RevisionCommands(events) =>
      fact.afterRevision = fact.beforeRevision + 1)
  /\ (fact.action \in events =>
      <<fact.beforeStatus, fact.action, fact.afterStatus>> \in moves)
  /\ (fact.action = "delete" =>
      /\ fact.afterStatus = "absent"
      /\ fact.afterRevision = 0)
  /\ (fact.action \notin events \union {"delete"} =>
      fact.afterStatus = fact.beforeStatus)

\* A refused command leaves the status and the revision as they were.
\* @type: ({ beforeStatus: Str, afterStatus: Str, beforeRevision: Int, afterRevision: Int, a }) => Bool;
KeptRow(fact) ==
  /\ fact.afterStatus = fact.beforeStatus
  /\ fact.afterRevision = fact.beforeRevision

\* The verdict that a command must get. The shared refusals come first. A
\* command that passes them gets the verdict of the rules of its own record,
\* which the caller gives. A record with no rule of its own gives written.
\* @type: (Set(<<Str, Str, Str>>), Set(Str), { action: Str, beforeStatus: Str, beforeRevision: Int, requestRevision: Int, a }, Str) => Str;
VerdictOf(moves, events, fact, ownVerdict) ==
  LET refusal == SharedRefusal(moves, events, fact) IN
  IF refusal = "none" THEN ownVerdict ELSE refusal

\* A fact is safe when its verdict is the expected one, and the row holds
\* what that verdict requires. The caller gives the expected verdict. It also
\* gives the check of the other stored values of its record: one for a
\* written command, and one for a command that wrote nothing.
\* @type: (Set(<<Str, Str, Str>>), Set(Str), { action: Str, outcome: Str, beforeStatus: Str, afterStatus: Str, beforeRevision: Int, afterRevision: Int, a }, Str, Bool, Bool) => Bool;
SafeRowCommand(moves, events, fact, expected, writtenRest, keptRest) ==
  /\ fact.outcome = expected
  /\ (fact.outcome = "written" =>
      WrittenRow(moves, events, fact) /\ writtenRest)
  /\ (fact.outcome /= "written" => KeptRow(fact) /\ keptRest)

\* Start at a new row. The caller gives the status that a create writes. No
\* fact is unsafe yet. In Init, := assigns the first value of a variable.
\* @type: (Str, Bool, Str) => Bool;
StartRow(status, safeSoFar, firstStatus) ==
  /\ status := firstStatus
  /\ safeSoFar := TRUE

\* Apply one fact to the status of a row, and remember an unsafe fact. The
\* fact must start at the current status. A prime names the value after the
\* step, and := assigns it. Callers pass state variables for status and
\* safeSoFar. After substitution, a prime applies to those variables.
\* safeSoFar is model evidence, not stored data. It stays FALSE after one
\* unsafe fact. This rule does not refuse an unsafe fact. The Safety of the
\* caller must reject it.
\* @type: (Str, Bool, { beforeStatus: Str, afterStatus: Str, a }, Bool) => Bool;
ApplyRow(status, safeSoFar, fact, safe) ==
  /\ fact.beforeStatus = status
  /\ status' := fact.afterStatus
  /\ safeSoFar' := (safeSoFar /\ safe)

\* Apply one observed fact to the row status, one boolean companion flag, and
\* safety memory. The fact must match both the current status and flag before
\* the step.
\* @type: (Str, Bool, Bool, { beforeStatus: Str, afterStatus: Str, a }, Bool, Bool, Bool) => Bool;
ApplyFlaggedRow(status, flag, safeSoFar, fact, beforeFlag, afterFlag, safe) ==
  /\ beforeFlag = flag
  /\ flag' := afterFlag
  /\ ApplyRow(status, safeSoFar, fact, safe)
=================================================================================
