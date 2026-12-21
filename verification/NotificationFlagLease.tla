----------------------- MODULE NotificationFlagLease -----------------------
EXTENDS NotificationFlagLeaseData

\* notificationMachine in scripts/verify-models/notification-flag-lease.ts
\* describes one attendee who still needs an email and a webhook. A worker
\* can restore one side and keep the other. A second worker can then take
\* the restored side. The stored flags come from SQL. Each lease records
\* the worker that must either restore the debt or report an accepted send.
\* The compiler emits the available moves. Apalache chooses their order.
\* The model assumes serial claim transactions and truthful delivery results.
\* It does not cover a crash, forced sends, failed writes or eventual delivery.

\* The email starts at 2 (admin), the webhook at 1 (online). Neither has a lease.
Init == InitialValues

\* Each debt must retain its colour until a worker holds it or a send succeeds.
Safety == InDomain /\ Allowed

\* The workers can Claim, Restore, Send or pause. A restore needs its own lease.
Next == Advance \/ UNCHANGED State
=============================================================================
