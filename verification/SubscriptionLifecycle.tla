---------------------- MODULE SubscriptionLifecycle ----------------------
EXTENDS SubscriptionLifecycleData

\* Read verification/SubscriptionLifecycle.model and subscriptionRules in
\* scripts/verify-models/models/subscription-lifecycle/rules.ts.
\* The checkout status can be any supported Stripe status.
Init == InitialValues

\* An ended row must account for every paid renewal.
Safety == Allowed

\* Stripe can change, a command can run, or nothing can change.
Next == Advance \/ UNCHANGED State
=============================================================================
