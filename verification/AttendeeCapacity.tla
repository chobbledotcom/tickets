----------------------------- MODULE AttendeeCapacity -----------------------------
\* An edit to a ticket or a service event must not overwrite a later save.
\* For example, two tabs can both try to release the same workshop places.
\* EXTENDS imports integer arithmetic and the generated example records below.
EXTENDS Apalache, Integers, AttendeeCapacityData

\* A listing is an item that a visitor can book, such as a workshop.
\* An attendee record holds the ticket details. It can hold several places.
\* A line links that attendee to one listing and states the number of places.
\* One attendee can have several lines, for different listings or package paths.
\* A package path identifies the bundle through which the line was booked.
\*
\* A slot here means one listing whose occupied places share a capacity total.
\* Slot one and slot two are two separate example listings, with ids 1 and 2.
\* They are not two people, two database columns, or two times in a schedule.
\* The slots have no dates. A service event can have a job date of its own.
\* QuantityOne is slot one's limit of three places. QuantityTwo is slot two's
\* limit of two places. These small limits expose full and nearly full cases.
\* slot1Total = 3 means all three places on the first listing are occupied.
\* That total includes other attendees, not only the attendee under edit.
\*
\* An edit supplies the final lines that the attendee must hold.
\* A batch is the set of database writes for that edit, in one transaction.
\* A customer ticket must keep one line. A service event reserves places
\* for a job, not a customer. It can release all its places and keep the job.
\* The required result is all writes together or none, even with zero lines.
\* For example, a batch can add one place on slot two, then fail to add two
\* places on a nearly full slot one. The earlier write must not survive.
\*
\* A fact is one prepared example's result, not a live customer record.
\* scripts/verify-models/attendee-capacity.ts supplies LineFacts and BatchFacts.
\* fitsFor executes lineStatementFor. For nonempty customer edits,
\* batchFactFor runs buildAttendeeEditBatch and reads storedTotals before
\* and after the attempt, even when the batch fails. The builders live in
\* src/shared/db/attendees/atomic-update.ts. Their capacity predicate comes
\* from capacityConditionFor in src/shared/db/capacity.ts.
\* scripts/verify-models/attendee-capacity-seed.ts uses the production schema
\* and triggers. It supplies one attendee under edit, empty group tables,
\* and two slots with caps three and two. Quantities count places, not rows.
\* Cases cover inserts, updates, preserves, a preserve on an inactive listing,
\* deletes, zero quantity, package paths, an empty edit and a later refusal.
\* Distinct package paths permit two lines on one slot without duplicate keys.
\* Line fits are separate writes on fresh seeds, not intermediate batch reads.
\* For customer batches the deliberate capacity constraint signals refusal.
\*
\* scripts/verify-models/attendee-capacity-service.ts runs applyAttendeeAtomicEdit
\* for an empty customer edit and updateServicingEvent for ServiceFacts.
\* The latter calls servicingRevisionGuardSql before the line writes.
\* It writes the date after them. The caller reports success or a typed
\* refusal. Unexpected database errors stop the producer.
\* Original means the first read. Before means after any competing write,
\* just before the batch. After means a fresh read once the attempt ends.
\* The producer compares raw encrypted details and the visible form revisions
\* from servicingStateRevision. Even a save of identical details can change
\* the encrypted value. No key or encrypted value enters these facts.
\* We assume distinct encryption on each save and one hold per service slot.
\* The schedule puts the other write after preflight. It does not explore
\* every schedule, dated capacity, group caps, permissions or the HTTP route.

\* These variables are model-only snapshots, not a transaction log. committed
\* records a prior accepted fact. Slot totals include other attendees' demand.
\* lineCount counts this attendee's rows, even a row with zero places.
VARIABLES
  \* TRUE after a batch fact reports acceptance. It does not mean SQL is open.
  \* @type: Bool;
  committed,
  \* TRUE if the most recent accepted edit was for a job, not a ticket.
  \* @type: Bool;
  serviceEvent,
  \* Model evidence only. A failed service check must remain visible.
  \* @type: Bool;
  serviceSafe,
  \* Occupied places on example listing 1, across all its attendee lines.
  \* @type: Int;
  slot1Total,
  \* Occupied places on example listing 2, with its own separate limit.
  \* @type: Int;
  slot2Total,
  \* This attendee's line rows, not their place quantity or the listing total.
  \* @type: Int;
  lineCount

\* Int permits all integers. TypeOK alone imposes no non-negative lower bound.
\* Name == expression defines a rule. It does not assign a program variable.
\* \in means "belongs to". BOOLEAN contains the two values TRUE and FALSE.
TypeOK ==
  /\ committed \in BOOLEAN
  /\ serviceEvent \in BOOLEAN
  /\ serviceSafe \in BOOLEAN
  /\ slot1Total \in Int
  /\ slot2Total \in Int
  /\ lineCount \in Int

\* Every accepted batch fact and current snapshot must stay at or below the
\* two slot caps. \A means every fact, including facts absent from a run.
\* /\ requires both conditions. => means "if the left side, then the right".
\* This law checks upper bounds, not all possible stored-data corruption.
NoOverfill ==
  /\ \A fact \in BatchFacts :
       fact.commits =>
         /\ fact.slot1AfterTotal <= QuantityOne
         /\ fact.slot2AfterTotal <= QuantityTwo
  /\ slot1Total <= QuantityOne
  /\ slot2Total <= QuantityTwo

\* An accepted batch must have no independently refused desired line. The
\* batch identifier joins its LineFacts. A different batch imposes no condition.
\* Each batch name connects one edit result to the line results for that edit.
\* fits means that the individual line's write affected one row on a fresh seed.
\* This implication cannot prove that a refused batch left storage untouched.
NoPartialCommit ==
  \A fact \in BatchFacts :
    fact.commits =>
      \A line \in LineFacts :
        line.batch /= fact.batch \/ line.fits

\* A refused batch must leave the actual pre-write rows and totals intact.
\* Another customer can already hold the last places at this point.
RefusalKeepsRows ==
  \A fact \in BatchFacts :
    ~fact.commits =>
      /\ fact.lineCountAfter = fact.lineCountBefore
      /\ fact.slot1AfterTotal = fact.slot1BeforeTotal
      /\ fact.slot2AfterTotal = fact.slot2BeforeTotal

\* A customer must keep at least one line. A zero-quantity line still counts.
\* Only an accepted service edit can leave zero lines.
CommittedHoldsLine ==
  /\ \A fact \in BatchFacts :
       fact.commits => fact.lineCountAfter >= (IF fact.service THEN 0 ELSE 1)
  /\ committed => lineCount >= (IF serviceEvent THEN 0 ELSE 1)

\* The batch name links each service observation to its counts in both
\* directions. \E permits any matching example, not only the first one.
\* Require an empty release and a save that looks unchanged to the operator.
ServiceCoverage ==
  /\ \A fact \in BatchFacts :
       fact.service = (\E edit \in ServiceFacts : edit.batch = fact.batch)
  /\ \A edit \in ServiceFacts :
       \E fact \in BatchFacts : fact.batch = edit.batch
  /\ \E fact \in BatchFacts :
       fact.service /\ fact.commits /\ fact.lineCountAfter = 0
  /\ \E edit \in ServiceFacts :
       edit.sameRevisionAtWrite /\ ~edit.sameBlobAtWrite

\* A job has one stored date and up to two holds. Compare each independently
\* of the encrypted name. If the name changes and then changes back, only
\* the encrypted details can expose the second save.
\* @type: ($serviceFactsFact) => Bool;
CurrentSnapshot(edit) ==
  /\ edit.sameBlobAtWrite
  /\ edit.sameRevisionAtWrite
  /\ edit.beforeDate = edit.originalDate
  /\ edit.beforeOne = edit.originalOne
  /\ edit.beforeTwo = edit.originalTwo

\* Remove this job's own places before adding its requested places.
\* The two limits give an expectation independent of the SQL predicate.
\* @type: ($batchFactsFact, $serviceFactsFact) => Bool;
ServiceFits(fact, edit) ==
  /\ fact.slot1BeforeTotal - edit.beforeOne + edit.requestOne <= QuantityOne
  /\ fact.slot2BeforeTotal - edit.beforeTwo + edit.requestTwo <= QuantityTwo

\* If another tab deletes the job, there is no job to edit. If it saves
\* first, report a conflict, even if a customer also takes the last places.
\* Only a current edit can fail for lack of space.
\* @type: ($batchFactsFact, $serviceFactsFact) => Str;
ExpectedResult(fact, edit) ==
  IF ~edit.beforeExists THEN "deleted"
  ELSE IF ~CurrentSnapshot(edit) THEN "stale"
  ELSE IF ServiceFits(fact, edit) THEN "saved"
  ELSE "capacity"

\* A successful edit must replace the encrypted details and write the date.
\* In these examples each positive hold needs one row, even for two places.
\* @type: ($batchFactsFact, $serviceFactsFact) => Bool;
ServiceSaved(fact, edit) ==
  /\ edit.afterExists
  /\ ~edit.keptBlob
  /\ edit.afterName = edit.requestName
  /\ edit.afterDate = edit.requestDate
  /\ edit.afterOne = edit.requestOne
  /\ edit.afterTwo = edit.requestTwo
  /\ fact.lineCountAfter = (IF edit.requestOne > 0 THEN 1 ELSE 0)
                          + (IF edit.requestTwo > 0 THEN 1 ELSE 0)
  /\ fact.slot1AfterTotal = fact.slot1BeforeTotal - edit.beforeOne + edit.requestOne
  /\ fact.slot2AfterTotal = fact.slot2BeforeTotal - edit.beforeTwo + edit.requestTwo

\* Keep the other writer's result, not the state from the first read.
\* A deleted row must stay absent. A refusal must not replace the name,
\* even with fresh encryption of the same name.
\* @type: ($serviceFactsFact) => Bool;
ServiceRefused(edit) ==
  /\ edit.beforeExists = edit.afterExists
  /\ edit.keptBlob
  /\ edit.afterName = edit.beforeName
  /\ edit.afterDate = edit.beforeDate
  /\ edit.afterOne = edit.beforeOne
  /\ edit.afterTwo = edit.beforeTwo

\* The error that the caller reports and the database state must both agree
\* with the independent expectation. This step checks the selected batch.
\* @type: ($batchFactsFact) => Bool;
ServiceEditOK(fact) ==
  \A edit \in ServiceFacts :
    edit.batch = fact.batch =>
      /\ edit.outcome = ExpectedResult(fact, edit)
      /\ fact.commits = (edit.outcome = "saved")
      /\ IF fact.commits THEN ServiceSaved(fact, edit) ELSE ServiceRefused(edit)

\* A preserve retains the same slot, range and quantity. A preserve-only edit
\* must commit even if its listing is inactive. It requests no extra capacity.
PreserveOnlyCommits ==
  \A fact \in BatchFacts : fact.preserveOnly => fact.commits

\* Safety is the full set of conditions that must remain true.
\* First the checker tests Init. It then tests one Next step from any state
\* that satisfies Safety. Both checks together establish the rules for any
\* finite sequence of these abstract steps, not every SQL input or transaction.
Safety ==
  /\ TypeOK
  /\ NoOverfill
  /\ NoPartialCommit
  /\ RefusalKeepsRows
  /\ ServiceCoverage
  /\ serviceSafe
  /\ CommittedHoldsLine
  /\ PreserveOnlyCommits

\* Init is an empty abstract snapshot, not a seed read. It has no accepted
\* batch yet. Individual scenario seeds can already contain attendee rows.
Init ==
  /\ committed := FALSE
  /\ serviceEvent := FALSE
  /\ serviceSafe := TRUE
  /\ slot1Total := 0
  /\ slot2Total := 0
  /\ lineCount := 0

\* \E selects any batch fact without a source-state guard. An accepted fact
\* replaces the snapshot with its observed totals and row count. A refused
\* fact leaves the last accepted snapshot intact. A prime names a next value.
\* This replays independent outcomes, not a sequence of edits on one database.
\* The service check reads both accepted and refused outcomes.
BatchStep ==
  \E fact \in BatchFacts :
    /\ committed' := IF fact.commits THEN TRUE ELSE committed
    /\ serviceEvent' := IF fact.commits THEN fact.service ELSE serviceEvent
    /\ serviceSafe' := (serviceSafe /\ ServiceEditOK(fact))
    /\ slot1Total' := IF fact.commits THEN fact.slot1AfterTotal ELSE slot1Total
    /\ slot2Total' := IF fact.commits THEN fact.slot2AfterTotal ELSE slot2Total
    /\ lineCount' := IF fact.commits THEN fact.lineCountAfter ELSE lineCount

\* \/ means "or". Next describes all permitted alternatives, not their order.
\* UNCHANGED permits a step with no effect. No rule requires an edit to occur.
\* This is safety: no bad state. It is not liveness: an edit eventually finishes.
Next ==
  BatchStep \/ UNCHANGED <<committed, serviceEvent, serviceSafe, slot1Total, slot2Total, lineCount>>

=============================================================================
