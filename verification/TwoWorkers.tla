-------------------------- MODULE TwoWorkers --------------------------
EXTENDS TwoWorkersData

\* scripts/verify-models/two-workers.ts declares the model in refundMachine.
\* The compiler in finite.ts expands the local moves, not the event order.
\* Two runs seek the same refund. Only the current run can release the row.
\* When w1 pauses and w2 takes its expired claim, w1 can still return.
\* The row comes from grantClaim and settledRowState. The stages and
\* staleRelease record history, not database fields. A clock step only permits
\* takeover. Even an empty row must refuse a displaced run after w2 finishes.
\* No SQL race, provider payment, clock duration or eventual progress is proved.

\* == defines a rule. Both workers start ready with no stored claim.
Init == InitialValues

\* Check the start and each step from any safe state. The stored owner and
\* the only active worker must agree. No stale settlement can succeed.
Safety == InDomain /\ Allowed

\* Choose Take, Expire, Settle, Restart or a pause. Only a completed run
\* can restart. A refusal or a pause preserves every field.
Next == Advance \/ UNCHANGED State
=============================================================================
