------------------------ MODULE StockCatalogueImpact ------------------------
\* A booking reserves places on a listing, such as a camp. A kit is a stock
\* item with accessories. A link specifies the units of an accessory per kit.
\* A preview shows the stock needs before and after a proposed link edit.
\* A review for bookings 7 and 8 must not authorise a change for 7 and 9,
\* even if both pairs need three lamps before the edit and six afterwards.
EXTENDS Apalache, Integers, ModelRules, StockCatalogueImpactData

\* scripts/verify-models/stock-catalogue-impact.ts supplies CommandFacts.
\* It calls reviewImpact in src/shared/stock/catalogue-impact.ts for kit 1
\* and lamp 2. It tries the returned code, no code and an unrelated code.
\* Observed: the verdict, the rows in a refusal and the verdict on a retry
\* with that refusal's code. Allowed means no preview and no retry.
\* Derived: sameEdit and sameOrders compare the complete inputs with those
\* of the original preview, not the code or totals. Order includes each
\* booking row, its quantity and the stock changes for that row.
\* Assumed: the inputs give the actual effects in a stable order. These
\* examples do not check how the app finds the rows, locks or writes data,
\* or handles HTTP. They do not prove that staff read a preview.
VARIABLES
  \* The last example name in the trace, or "none" before the first step.
  \* @type: Str;
  lastReview,
  \* Model evidence only. One wrong decision keeps this flag false.
  \* @type: Bool;
  reviewsSafe

\* == defines a rule. Require examples that a total alone cannot distinguish.
\* Each \E asks for at least one such fact in the complete input table.
Coverage ==
  /\ \E f \in CommandFacts : f.orderCount = 0
  /\ \E f \in CommandFacts : f.confirmation = "missing" /\ f.orderCount > 0
  /\ \E f \in CommandFacts : f.confirmation = "unrelated" /\ f.orderCount > 0
  /\ \E f \in CommandFacts : f.confirmation = "review" /\ f.sameEdit /\ f.sameOrders
  /\ \E f \in CommandFacts : f.confirmation = "review" /\ ~f.sameEdit /\ f.sameOrders
  /\ \E f \in CommandFacts :
       /\ f.confirmation = "review" /\ f.sameEdit /\ ~f.sameOrders
       /\ f.beforeUnits = 3 /\ f.afterUnits = 6

\* Only an empty impact or a review of both current inputs permits the edit.
\* A refusal must show the current rows and give a code that permits a retry.
\* @type: ($commandFactsFact) => Bool;
ExactDecision(f) ==
  LET reviewed == f.confirmation = "review" /\ f.sameEdit /\ f.sameOrders
  IN IF f.orderCount = 0 \/ reviewed
     THEN f.outcome = "allowed"
     ELSE f.outcome = "refused" /\ f.previewCurrent /\ f.retryAccepted

\* The checker tests coverage and the flag at the start. It also checks
\* one step from every state that satisfies Safety, not only the start.
Safety ==
  /\ Coverage
  /\ lastReview \in {"none"} \cup {f.sample : f \in CommandFacts}
  /\ reviewsSafe \in BOOLEAN
  /\ reviewsSafe

\* Start before any decision. No database state forms part of the model.
Init ==
  /\ lastReview := "none"
  /\ reviewsSafe := TRUE

\* These are possible steps, not a fixed sequence. The checker can select
\* any observation, even a refusal. AttemptedEdge records the sample and
\* retains any failure. Its primes mark the next values. An idle step
\* changes nothing and no rule requires eventual acceptance.
Next ==
  \/ \E f \in CommandFacts :
       AttemptedEdge(lastReview, f.sample, ExactDecision(f), reviewsSafe)
  \/ UNCHANGED <<lastReview, reviewsSafe>>

=============================================================================
