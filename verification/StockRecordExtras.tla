---------------------------- MODULE StockRecordExtras ----------------------------
\* The production facts each use a stock item or a stock location. A current
\* save selects one attribute option. An old save tries to clear that option.
\* The operator adds a note and an image use before the delete. After the
\* delete, another request tries each write again.
\* The model assumes that each transaction finishes before the next starts.
EXTENDS Apalache, Integers, StockRecordExtrasData

VARIABLE
  \* @type: Bool;
  safeSoFar

Init == safeSoFar := TRUE

\* The fact must show that the old save kept the current choice.
\* @type: ($attachmentFactsFact) => Bool;
KeepsChoice(fact) ==
  /\ fact.staleOutcome = "stale"
  /\ ~fact.changed

\* The delete removes the links and refuses each late write.
\* @type: ($attachmentFactsFact) => Bool;
KeepsDeleted(fact) ==
  /\ fact.imagesAfterDelete = 0
  /\ fact.notesAfterDelete = 0
  /\ fact.optionsAfterDelete = 0
  /\ ~fact.laterImageUse
  /\ ~fact.laterNote

Next ==
  \E index \in AttachmentFactsIndices:
    LET fact == AttachmentFactsAt(index) IN
    safeSoFar' := (safeSoFar /\ KeepsChoice(fact) /\ KeepsDeleted(fact))

Safety == safeSoFar = TRUE
=================================================================================
