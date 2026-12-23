-------------------------- MODULE SealedOrder --------------------------
EXTENDS SealedOrderData

\* Read verification/SealedOrder.model and orderRules in
\* scripts/verify-models/models/sealed-order/rules.ts.
\* The initial verdict includes the required callback and cleanup evidence.
Init == InitialValues

\* The history includes places and refund requests even after row loss.
Safety == Allowed

\* A provider message, reservation, receipt, deletion, clock step or pause.
Next == Advance \/ UNCHANGED State
=============================================================================
