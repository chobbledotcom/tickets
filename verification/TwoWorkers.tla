-------------------------- MODULE TwoWorkers --------------------------
EXTENDS TwoWorkersData

\* Read verification/TwoWorkers.model and refundMachine in
\* scripts/verify-models/models/two-workers/model.ts.
\* Both runs start ready with no stored claim.
Init == InitialValues

\* The stored owner and the only active run must agree, with no stale release.
Safety == InDomain /\ Allowed

\* Choose Take, Expire, Settle, Restart or a pause.
Next == Advance \/ UNCHANGED State
=============================================================================
