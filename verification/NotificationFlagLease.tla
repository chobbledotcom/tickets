----------------------- MODULE NotificationFlagLease -----------------------
EXTENDS NotificationFlagLeaseData

\* Read verification/NotificationFlagLease.model and notificationMachine in
\* scripts/verify-models/models/notification-flag-lease/model.ts.
\* The email starts at admin (2) and the webhook at online (1), both unclaimed.
Init == InitialValues

\* Each debt keeps its colour until a recovery holds it or a send succeeds.
Safety == InDomain /\ Allowed

\* Choose Claim, Restore, Send or a pause.
Next == Advance \/ UNCHANGED State
=============================================================================
