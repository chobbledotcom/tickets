---------------------- MODULE SubscriptionLifecycle ----------------------
EXTENDS SubscriptionLifecycleData

\* Read subscriptionRules in scripts/verify-models/subscriptions/lifecycle-rules.ts.
\* The checkout status can be any supported Stripe status.
Init == InitialValues

\* An ended row must account for every paid renewal.
Safety == Allowed

\* Stripe can change, a command can run, or nothing can change.
Next == Advance \/ UNCHANGED State
=============================================================================
