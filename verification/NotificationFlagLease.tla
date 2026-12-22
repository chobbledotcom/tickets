----------------------- MODULE NotificationFlagLease -----------------------
EXTENDS NotificationFlagLeaseData

\* notificationMachine in scripts/verify-models/notification-flag-lease.ts
\* describes one attendee who still needs an email and a webhook. A worker
\* can restore one side and keep the other. A second worker can then take
\* the restored side. The stored flags come from SQL. Restore uses the
\* colours that Claim returned. Each lease records which recovery holds
\* the debt. The caller, not SQL, must return only the sides it still holds.
\* The compiler emits the available moves. Apalache chooses their order.
\* The model assumes serial claim transactions and truthful delivery results.
\* It excludes a normal send in flight at claim time, forced sends, crashes,
\* failed writes and eventual delivery.

\* == defines a rule. The email starts at 2 (admin) and the webhook at 1
\* (online). Neither has a lease.
Init == InitialValues

\* Check the start and each step from any safe state. Each debt must retain
\* its colour until a worker holds it or a send succeeds.
Safety == InDomain /\ Allowed

\* Choose Claim, Restore, Send or a pause. A claim with no work and a pause
\* change nothing. A recovery send ends its lease without another write.
Next == Advance \/ UNCHANGED State
=============================================================================
