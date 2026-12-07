-------------------------- MODULE StockLocationCommands --------------------------
\* Two operators send commands for one stock location, such as a bin.
\* An operator reads Full to open the bin again. The other operator puts it
\* in quarantine first. The old command must not clear the quarantine.
\* Two delete requests can also read a retired bin before the first deletes it.
\* The second must get not found, not a server error.
EXTENDS Apalache, Integers, StockLocationCommandsData

\* scripts/verify-models/stock-location-commands.ts runs the production
\* commands against the production schema. Each fact records a verdict and
\* two stored reads. Zero is a missing revision, not a value in the database.
\* A step selects an observed command for the current row. It does not check
\* that a command is safe before it applies the fact.
\* The domain is one empty bin and the example revisions 2 through 4.
\* The steps assume that the write transaction serializes its work. They do
\* not prove the database lock, the HTTP response, or the state of the page.
VARIABLES
  \* The stored status, or absent after the row is deleted.
  \* @type: Str;
  status,
  \* The stored revision, which increases for each status change.
  \* @type: Int;
  revision,
  \* The revision the operator read for Open again, or zero before the read.
  \* @type: Int;
  seenRevision,
  \* The number of delete requests that read the row but did not yet write.
  \* @type: Int;
  pendingDeletes,
  \* The model keeps FALSE after the first unsafe observed result.
  \* @type: Bool;
  safeSoFar

\* \in checks membership. /\ connects conditions that must all hold.
TypeOK ==
  /\ status \in {"full", "quarantine", "active", "retired", "absent"}
  /\ revision \in {0, 2, 3, 4}
  /\ (status = "full" => revision = 2)
  /\ (status = "absent") = (revision = 0)
  /\ seenRevision \in {0, 2}
  /\ pendingDeletes \in 0..2
  /\ safeSoFar \in BOOLEAN

\* These rules do not read the production guards as their expected result.
\* => means that the left condition requires the right condition.
\* @type: ($commandFactsFact) => Bool;
SafeCommand(fact) ==
  /\ (fact.beforeStatus = "absent" => fact.outcome = "not-found")
  /\ (fact.action /= "delete" /\ fact.beforeStatus /= "absent" /\
      fact.requestRevision /= fact.beforeRevision => fact.outcome = "stale")
  /\ (fact.outcome /= "written" =>
      /\ fact.afterStatus = fact.beforeStatus
      /\ fact.afterRevision = fact.beforeRevision)
  /\ (fact.outcome = "written" =>
      IF fact.action = "delete"
      THEN fact.beforeStatus = "retired" /\ fact.afterStatus = "absent"
      ELSE fact.afterRevision = fact.beforeRevision + 1)

\* Start when the first operation marks a new bin Full, before either read.
Init ==
  /\ status := "full"
  /\ revision := 2
  /\ seenRevision := 0
  /\ pendingDeletes := 0
  /\ safeSoFar := TRUE

\* A prime names the value after a step. UNCHANGED keeps the listed values.
ReadForReopen ==
  /\ status = "full"
  /\ seenRevision = 0
  /\ seenRevision' := revision
  /\ UNCHANGED <<status, revision, pendingDeletes, safeSoFar>>

\* Both requests can read the retired bin before either delete writes.
ReadForDelete ==
  /\ status = "retired"
  /\ pendingDeletes < 2
  /\ pendingDeletes' := pendingDeletes + 1
  /\ UNCHANGED <<status, revision, seenRevision, safeSoFar>>

\* \E selects any matching observation, not just the first. The request
\* revision for Open again comes from the earlier read, not the live row.
ApplyCommand ==
  \E fact \in CommandFacts:
    /\ fact.beforeStatus = status
    /\ fact.beforeRevision = revision
    /\ (fact.action = "reopen" => fact.requestRevision = seenRevision)
    /\ (fact.action = "delete" => pendingDeletes > 0)
    /\ status' := fact.afterStatus
    /\ revision' := fact.afterRevision
    /\ seenRevision' := (IF fact.action = "reopen" THEN 0 ELSE seenRevision)
    /\ pendingDeletes' := (IF fact.action = "delete" THEN pendingDeletes - 1 ELSE pendingDeletes)
    /\ safeSoFar' := (safeSoFar /\ SafeCommand(fact))

\* The checker first checks Init, then one step from any state in Safety.
\* This proves the law for finite sequences of these example observations.
Safety == TypeOK /\ safeSoFar

\* The last choice permits a step with no change. The model makes no claim
\* about how soon an operator sends a command or a request completes.
Next ==
  ReadForReopen \/ ReadForDelete \/ ApplyCommand \/
  UNCHANGED <<status, revision, seenRevision, pendingDeletes, safeSoFar>>

=================================================================================
