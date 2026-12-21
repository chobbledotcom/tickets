---------------------- MODULE SubscriptionLifecycle ----------------------
EXTENDS Apalache, Integers, SubscriptionLifecycleData

\* A booking row links an attendee (a buyer) to a listing (a ticket). The row
\* keeps the status word that Stripe last reported for its subscription.
\* A renewal is a later payment of the plan. A ledger leg records its money.
\* The scheduled check asks Stripe about each live row. The owner can cancel a
\* live row from the Subscriptions page. Both commands write the status and
\* the paid renewals of the row.
\* For example, Stripe ends a subscription after one more paid renewal. The
\* row can become ended only in the write that also records that renewal.
\*
\* This model holds the state of one row and of its Stripe subscription. The
\* steps explore every order of Stripe changes, scheduled checks and owner
\* cancel requests. A cancel can end the Stripe subscription but fail to read
\* invoices. The next check must still see a live row and the unpaid ledger gap.
\* The handwritten rules join an indexed SQL result to four state fields.
\* A worker's finite event table does not express that join or the independent
\* choices of Stripe status and payment count.
\*
\* scripts/verify-models/subscriptions/lifecycle.ts supplies the facts.
\* lifecycle-run.ts puts a row in each state. It runs runSubscriptionCheck or
\* cancelOwnerSubscription, and reads the row and the ledger afterwards. No
\* helper rebuilds that orchestration. The route of the cancel form only turns
\* the answer into a message. The Stripe replies are supplied assumptions.
\*
\* == defines a rule, not an assignment. A prime names the state after a step.
\* A model permits steps; it does not execute this text from top to bottom.

\* A live subscription can still charge the buyer. The groups below state
\* the business rule independently of the application's status table.
LiveStatuses == {"active", "incomplete", "past_due", "paused", "trialing", "unpaid"}
EndedStatuses == {"canceled", "incomplete_expired"}

VARIABLES
  \* The status word that the booking row holds.
  \* @type: Str;
  stored,
  \* The status word that Stripe holds. This is not a database column.
  \* @type: Str;
  provider,
  \* The renewals that Stripe holds as paid. The model stops at one.
  \* @type: Int;
  paid,
  \* The renewals that the ledger holds for this row.
  \* @type: Int;
  recorded,
  \* FALSE remembers any command whose own result broke a law. A later good
  \* command cannot hide it. This flag is model evidence, not a column.
  \* @type: Bool;
  movesSafe

\* The producer lists each expected move before it runs that command, and
\* each move keeps its position in that list. Direct tests compare each input
\* with its stored start state and require one result for each combination.
\* The witness lines require that the important results exist at all.
Coverage ==
  /\ Statuses = LiveStatuses \cup EndedStatuses
  /\ MovesCount = ExpectedMovesCount
  /\ \E m \in Moves :
       m.outcome = "cancelled" /\ m.recordedAfter > m.recorded
  /\ \E m \in Moves : m.outcome = "behind"
  /\ \E m \in Moves : m.outcome = "not_cancelled"
  /\ \E m \in Moves : m.outcome = "ended"
  /\ \E m \in Moves :
       /\ m.command = "check" /\ m.stored \in LiveStatuses
       /\ m.storedAfter \in EndedStatuses /\ m.recordedAfter > m.recorded
  /\ \E m \in Moves :
       /\ m.command = "check" /\ m.storedAfter \in LiveStatuses
       /\ m.storedAfter # m.stored

\* TypeOK bounds the paid renewals at one. It does not bound the ledger, so a
\* second record of one renewal reaches the law below.
TypeOK ==
  /\ stored \in Statuses
  /\ provider \in Statuses
  /\ paid \in {0, 1}
  /\ recorded \in Nat
  /\ movesSafe \in BOOLEAN

\* The ledger never holds a renewal that Stripe does not hold as paid. An
\* ended row needs an ended Stripe subscription, and it needs every paid
\* renewal in the ledger: the scheduled check never reads an ended row again.
StateSafe ==
  /\ recorded <= paid
  /\ (stored \in EndedStatuses =>
       (provider = stored /\ recorded = paid))

\* A refused read preserves the row and its ledger. The provider can still
\* have accepted a cancel. A later check then reads the end and the invoice.
\* A successful check records even a payment that leaves the status live.
\* @type: ($movesFact) => Bool;
MoveLaw(m) ==
  LET live == stored \in LiveStatuses
      cancel == m.command = "cancel"
      replied == live /\ m.reply # "subscription-refused"
      endedNow == cancel /\ replied /\ provider \in LiveStatuses
      committed == replied /\ m.reply = "answers"
  IN
  /\ m.otherLegs = 0
  /\ m.cancels = (IF live /\ cancel THEN 1 ELSE 0)
  /\ m.reads = (IF live /\ ~endedNow THEN 1 ELSE 0)
  /\ m.invoiceReads = (IF replied THEN 1 ELSE 0)
  /\ m.providerAfter = (IF endedNow THEN "canceled" ELSE provider)
  /\ m.storedAfter = (IF committed THEN m.providerAfter ELSE stored)
  /\ m.recordedAfter = (IF committed THEN paid ELSE recorded)
  /\ m.outcome = (IF ~cancel THEN "returned"
                  ELSE IF ~live THEN "ended"
                  ELSE IF ~replied THEN "not_cancelled"
                  ELSE IF committed THEN "cancelled" ELSE "behind")

\* The checker first checks Init. It then takes one Next step from any state
\* that satisfies Safety, not from a hand-picked reachable subset.
Safety == TypeOK /\ StateSafe /\ movesSafe

\* The checkout stores the status that Stripe reported, with no renewal yet.
\* A gap in the facts makes the first state unsafe.
Init ==
  /\ (\E initialStatus \in Statuses :
        /\ stored := initialStatus
        /\ provider := initialStatus)
  /\ paid := 0 /\ recorded := 0
  /\ movesSafe := Coverage

\* Stripe changes a live subscription to any status, and can take one renewal
\* payment. This step is an assumption about Stripe, not an observed fact. An
\* ended subscription does not change and takes no payment.
ProviderStep ==
  /\ provider \in LiveStatuses
  /\ (\E nextStatus \in Statuses : provider' := nextStatus)
  /\ (\E nextPaid \in {paid, 1} : paid' := nextPaid)
  /\ UNCHANGED <<stored, recorded, movesSafe>>

\* The fact starts from the current state.
\* @type: ($movesFact) => Bool;
StartsHere(m) ==
  /\ m.stored = stored /\ m.provider = provider
  /\ m.paid = paid /\ m.recorded = recorded

\* The existential choice permits any command and reply for the current
\* row, Stripe status and money. The guard reads the previous step's results,
\* never the verdict. Refusal is a real step and can leave Stripe ahead.
CommandStep ==
  \E index \in MovesIndices :
    LET m == MovesAt(index) IN
    /\ StartsHere(m)
    /\ movesSafe' := (movesSafe /\ m.position = index /\ MoveLaw(m))
    /\ stored' := m.storedAfter
    /\ provider' := m.providerAfter
    /\ recorded' := m.recordedAfter
    /\ UNCHANGED paid

\* Next permits a Stripe change, a command, or a pause. No fairness rule
\* requires a check to run. This is safety, not completion.
Next == ProviderStep \/ CommandStep \/
        UNCHANGED <<stored, provider, paid, recorded, movesSafe>>

\* Limits: one row, one month plan of 600 with no tax, at most one renewal,
\* and all eight statuses. Commands run one after another on one site. A
\* command that overlaps another needs the separate guarded SQL tests.
\* No provider network, scheduler
\* liveness, or Stripe truth is proved. Stripe replies must be truthful.
=============================================================================
