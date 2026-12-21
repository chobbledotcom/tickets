-------------------------- MODULE TwoWorkers --------------------------
EXTENDS TwoWorkersData

\* scripts/verify-models/two-workers.ts declares the model in refundMachine.
\* The compiler in finite.ts expands the local moves, not the event order.
\* Two runs seek the same refund. Only the current run can release the row.
\* When w1 pauses and w2 takes its expired claim, w1 can still return.
\* The row comes from grantClaim and settledRowState. The stages of the runs
\* record the history, not database fields. A clock step only permits takeover.
\* No SQL race, provider payment, clock duration or eventual progress is proved.

\* Both workers start ready with no stored claim.
Init == InitialValues

\* The stored owner and the only active worker must agree, even after expiry.
Safety == InDomain /\ Allowed

\* Take, Expire, Settle or pause. A refused operation preserves every field.
Next == Advance \/ UNCHANGED State
=============================================================================
