-------------------------- MODULE SealedOrder --------------------------
EXTENDS Apalache, Integers, ModelRules, SealedOrderData

\* One session names a paid checkout for one place at 600 pence. A callback
\* is a provider message about it. A delivery can repeat an earlier callback.
\* A ticket gives an attendee one place on a listing. A ledger leg records a
\* money movement. Legs for this sale share a group key from the session id.
\* A temporary payment row holds a reservation or the result of a callback.
\* The sealed order holds the buyer and the items. A receipt replaces the
\* order after settlement and keeps no personal details.
\*
\* Example: a sale succeeds but its receipt write stops. The price goes up
\* to 900 pence and the temporary row goes. A replay must recover the owner
\* from the sale, not refund the live ticket or admit another person. After
\* an attendee delete, the same legs no longer imply a live ticket.
\*
\* scripts/verify-models/sealed-order.ts supplies SealedOrderData. The
\* deliveries producer runs settlePaymentCallback on isolated Stripe data.
\* It reads the order, row, ticket quantity, owner, payment legs, provider
\* requests and lost-order note. A held reply at the age limit and a stale
\* reservation one millisecond later are different edges. The replay producer
\* runs a failed subscription checkout through cleanup and repeated callbacks.
\* The receipts producer runs the normal and rejected-charge writers. The
\* retention producer calls runDatabasePruning at selected provider ages.
\* Provider replies and retry windows are inputs. Only cleanup uses Square.
\*
\* This handwritten relation joins observations on several stored fields.
\* A separate clock and two cumulative counts survive loss of either row.
\* The finite worker rules do not express these joins and numeric changes.
\* This is a set of possible histories, not instructions in execution order.
\* == defines a rule. A prime names the value after a step. /\ requires both
\* conditions. \/ permits either. \in means membership in a set.
VARIABLES
  \* order holds the buyer, receipt only the result, gone neither.
  \* @type: Str;
  bundle,
  \* none means absent. reserved means no outcome. finalized names a ticket.
  \* failed is a final refusal. refund_pending still has a held refund claim.
  \* @type: Str;
  row,
  \* unrecorded means no leg. booked names a live sale. orphaned means legs
  \* with no live ticket, after a delete or a refund of a zero-place order.
  \* @type: Str;
  ledger,
  \* Cumulative places granted, not the current roster. A delete cannot
  \* restore permission to book a second time.
  \* @type: Int;
  bookings,
  \* Number of refund requests sent to the provider in this history.
  \* @type: Int;
  refunds,
  \* Provider whose retention clock applies to this session.
  \* @type: Str;
  provider,
  \* Milliseconds since checkout, or since the Square link became payable.
  \* @type: Int;
  age,
  \* Model evidence only. FALSE retains a bad callback or incomplete input.
  \* @type: Bool;
  safe

\* A final success requires a live owner. A live sale cannot hold a refusal.
\* A receipt cannot sit beside an unresolved reservation or unfinished work.
\* @type: (Str, Str, Str) => Bool;
Compatible(b, r, l) ==
  /\ (r = "finalized" => l = "booked")
  /\ (r = "failed" => l # "booked")
  /\ (r = "refund_pending" => l = "unrecorded")
  /\ (b = "receipt" => r \notin {"reserved", "refund_pending"})

\* The first state does not depend on any generated fact. Missing source
\* edges must fail this check, not remove all starts or disable a bad step.
\* \A checks every specified case. \E permits any matching observation.
DeliveryCoverage ==
  \A b \in {"order", "receipt", "gone"} :
    \A r \in {"none", "reserved", "finalized", "failed"} :
      \A l \in {"unrecorded", "booked", "orphaned"} :
        \A stale \in BOOLEAN :
          (Compatible(b, r, l) /\ (~stale \/ r = "reserved")) =>
            \E f \in DeliveryFacts :
              /\ f.bundle = b /\ f.rowBefore = r
              /\ f.ledgerBefore = l /\ f.stale = stale

\* Require a start, a refusal after cleanup, a completion and its replay.
\* Their sources must join the order and the count left by earlier steps.
RefundCoverage ==
  \A n \in 1..4 :
    \E f \in RefundFacts :
      /\ f.pass = n /\ f.refused = (n <= 2)
      /\ f.bundle = (IF n = 1 THEN "order" ELSE "gone")
      /\ f.rowBefore = (IF n = 1 THEN "none" ELSE
                         IF n = 4 THEN "failed" ELSE "refund_pending")
      /\ f.refundsBefore = (IF n = 4 THEN 1 ELSE 0)
      /\ \E t \in RetentionFacts :
           /\ t.provider = "stripe" /\ t.age = f.age
           /\ (f.bundle = "gone" => t.removed)

\* Check receipt writers separately and require both sides of each clock.
Coverage ==
  /\ DeliveryCoverage /\ RefundCoverage
  /\ {f.rowBefore : f \in ReceiptFacts} = {"finalized", "failed"}
  /\ \A r \in {"none", "failed"} :
       \E f \in RejectedReceiptFacts : f.rowBefore = r
  /\ \A p \in {"stripe", "square"} :
       /\ \E t \in RetentionFacts : t.provider = p /\ t.age = 0
       /\ \E t \in RetentionFacts : t.provider = p /\ t.age = t.deadline
       /\ \E t \in RetentionFacts : t.provider = p /\ t.removed
       /\ \E t \in RetentionFacts : t.provider = p /\ t.removedFailure

\* Both cleanup jobs use the same clock for this checkout.
ProviderTimes == {t \in RetentionFacts : t.provider = provider}
CurrentRetention == {t \in ProviderTimes : t.age = age}

\* The two counters hold across all callbacks, not only the last delivery.
TypeOK ==
  /\ bundle \in BundleStates /\ row \in RowStates /\ ledger \in LedgerStates
  /\ bookings \in 0..1 /\ refunds \in 0..1 /\ safe \in BOOLEAN
  /\ provider \in {"stripe", "square"}
  /\ age \in {t.age : t \in ProviderTimes}

\* A booking needs its sale even after the payment row disappears. Deletion
\* can remove the owner but never the legs. A refund needs a refused order.
LedgerMatchesHistory ==
  /\ (ledger = "booked" => bookings = 1)
  /\ (ledger = "unrecorded" => bookings = 0)
  /\ (refunds = 1 => (ledger = "orphaned" /\ bookings = 0))

\* A missing bundle is too early through the provider's last retry.
RetentionSafe ==
  bundle = "gone" =>
    \A t \in ProviderTimes : age > t.deadline

\* Check the start and each successor of any state that satisfies Safety.
\* Together these checks cover finite histories of the supplied relation.
Safety ==
  /\ TypeOK /\ safe /\ Compatible(bundle, row, ledger)
  /\ LedgerMatchesHistory /\ RetentionSafe

\* Start after the seal, before any delivery, on either provider clock.
Init ==
  /\ bundle := "order" /\ row := "none" /\ ledger := "unrecorded"
  /\ bookings := 0 /\ refunds := 0 /\ age := 0
  /\ \E p \in {"stripe", "square"} : provider := p
  /\ safe := Coverage

\* The ledger outranks a reservation for a missing order. A fresh hold
\* without legs waits. Only a lost, unclaimed sale needs an alarm and retry.
\* @type: ($deliveryFactsFact) => Bool;
MissingAnswer(f) ==
  IF ledger # "unrecorded" \/ row = "failed"
  THEN f.answer = "settled" /\ ~f.alarms
  ELSE IF row = "reserved" /\ ~f.stale
       THEN f.answer = "held" /\ ~f.alarms
       ELSE f.answer = "unreadable" /\ f.alarms

\* Neither a held callback, a receipt nor a missing order can change any
\* stored result, create a ticket or send money back in these ordinary cases.
\* @type: ($deliveryFactsFact) => Bool;
NoWrite(f) ==
  /\ f.rowAfter = row /\ f.bundleAfter = bundle /\ f.ledgerAfter = ledger
  /\ f.ticketDelta = 0 /\ f.preserved

\* A readable order with no decision can sell once. A live sale heals the
\* payment row to the same owner. An orphaned sale cannot create a ticket.
\* A final refusal replays its stored result, even when it has no leg.
\* @type: ($deliveryFactsFact) => Bool;
WholeOrder(f) ==
  IF row = "reserved" /\ ~f.stale
  THEN f.answer = "held" /\ NoWrite(f)
  ELSE /\ f.bundleAfter = "receipt"
       /\ IF ledger = "unrecorded" /\ row # "failed"
          THEN /\ f.ticketDelta = 1 /\ f.ledgerAfter = "booked"
               /\ f.answer = "booked" /\ f.rowAfter = "finalized"
          ELSE /\ f.ticketDelta = 0 /\ f.preserved /\ f.ledgerAfter = ledger
               /\ IF ledger = "booked"
                  THEN f.answer = "booked" /\ f.rowAfter = "finalized"
                  ELSE f.answer = "settled" /\ f.rowAfter = "failed"

\* A receipt alone proves settlement, not permission to create a new row.
\* linked checks the stored attendee against this session's own line.
\* @type: ($deliveryFactsFact) => Bool;
DeliverySafe(f) ==
  /\ f.linked /\ f.refunds = 0
  /\ IF bundle = "gone"
     THEN NoWrite(f) /\ MissingAnswer(f)
     ELSE /\ ~f.alarms
          /\ IF bundle = "order" THEN WholeOrder(f)
             ELSE /\ NoWrite(f)
                  /\ f.answer = (IF row = "finalized" THEN "booked" ELSE "settled")

\* Select on the stored source, never on the answer or the effect. The
\* quantity delta can expose two places on one row. A held result must leave
\* the order whole. ChecksStillPass retains an earlier fault.
DeliveryStep ==
  \E f \in DeliveryFacts :
    /\ f.bundle = bundle /\ f.rowBefore = row /\ f.ledgerBefore = ledger
    /\ bundle' := f.bundleAfter /\ row' := f.rowAfter /\ ledger' := f.ledgerAfter
    /\ bookings' := bookings + f.ticketDelta /\ refunds' := refunds + f.refunds
    /\ safe' := ChecksStillPass(safe, DeliverySafe(f))
    /\ UNCHANGED <<provider, age>>

\* The subscription provider must confirm cancellation before a refund.
\* Refusal keeps the claim and no cash moves. Completion leaves one payment
\* and one refund of the same 600 pence, even on the next delivery.
\* @type: ($refundFactsFact) => Bool;
RefundSafe(f) ==
  /\ ~f.alarms /\ f.bundleAfter = bundle /\ f.plans = 1 /\ f.places = 0
  /\ IF f.refused
     THEN /\ f.answer = "retry" /\ f.rowAfter = "refund_pending" /\ f.held = 1
          /\ f.refundsAfter = 0 /\ f.paymentLegs = 0 /\ f.refundLegs = 0
          /\ f.returned = 0 /\ f.refundCash = 0
     ELSE /\ f.answer = "settled" /\ f.rowAfter = "failed" /\ f.held = 0
          /\ f.refundsAfter = 1 /\ f.paymentLegs = 1 /\ f.refundLegs = 1
          /\ f.returned = 600 /\ f.refundCash = 600 /\ f.referenceMatches

\* A deleted listing can start this alternative to a sale. A pending refund
\* can repeat a refusal, survive cleanup and then finish. The last callback
\* must read the result of that completion, not an unrelated starting row.
RefundStep ==
  \E f \in RefundFacts :
    /\ provider = "stripe" /\ age = f.age
    /\ f.bundle = bundle /\ f.rowBefore = row /\ f.refundsBefore = refunds
    /\ ledger = (IF refunds = 0 THEN "unrecorded" ELSE "orphaned")
    /\ row' := f.rowAfter /\ bundle' := f.bundleAfter
    /\ ledger' := IF f.paymentLegs = 0 THEN "unrecorded" ELSE "orphaned"
    /\ refunds' := f.refundsAfter
    /\ safe' := ChecksStillPass(safe, RefundSafe(f))
    /\ UNCHANGED <<bookings, provider, age>>

\* A row-only change cannot change the ticket history or receipt.
\* @type: (Str) => Bool;
SetRow(r) ==
  /\ row' := r
  /\ UNCHANGED <<bundle, ledger, bookings, refunds, provider, age, safe>>

\* Expose the gap before the holder finishes. The other delivery can find a
\* live hold, reclaim a stale one, or see a release before the next callback.
ReserveStep == bundle = "order" /\ row = "none" /\ SetRow("reserved")
ReleaseReserved == row = "reserved" /\ SetRow("none")

\* Abstract the atomic sale and final refusal before the separate receipt
\* write. A holder already read the whole order, even if cleanup now ran.
\* The full delivery above observes the actual writes on the normal path.
SettleBooked ==
  /\ row = "reserved" /\ ledger = "unrecorded"
  /\ row' := "finalized" /\ ledger' := "booked" /\ bookings' := bookings + 1
  /\ UNCHANGED <<bundle, refunds, provider, age, safe>>

SettleFailed ==
  /\ row = "reserved" /\ ledger = "unrecorded" /\ SetRow("failed")

\* Only the sealed row changes on a receipt write or a bundle prune.
\* @type: (Str) => Bool;
SetBundle(b) ==
  /\ bundle' := b
  /\ UNCHANGED <<row, ledger, bookings, refunds, provider, age, safe>>

\* A delayed receipt or a rejected charge uses its writer's observed rows.
\* A rejected order with unreadable items can leave no row. It cannot justify
\* a receipt beside a hold. Safety checks this after the write.
KeepReceipt ==
  /\ bundle = "order"
  /\ \E f \in ReceiptFacts \cup RejectedReceiptFacts :
       /\ f.rowBefore = row /\ (row = "none" => ledger = "unrecorded")
       /\ SetBundle("receipt")

\* The clock stays on one provider and never goes back. At one age the two
\* bounded cleanup jobs may select their respective rows in either order.
AdvanceTime ==
  \E t \in ProviderTimes :
    /\ t.age > age /\ age' := t.age
    /\ UNCHANGED <<bundle, row, ledger, bookings, refunds, provider, safe>>

PruneBundle ==
  /\ \E t \in CurrentRetention : t.removed
  /\ bundle # "gone" /\ SetBundle("gone")

\* The clock observes an unprotected failed row as old as the checkout. It
\* gives an earliest opportunity, not the timestamp of a later payment row.
PruneFailure ==
  /\ \E t \in CurrentRetention : t.removedFailure
  /\ row = "failed" /\ SetRow("none")

\* Legacy row loss is a disturbance, not a claim that cleanup deletes the
\* payment reference of a live ticket. Its owner and money remain.
LoseBookingRow == row = "finalized" /\ SetRow("none")

\* An operator delete removes the owner and the row, not the sale or history.
DeleteAttendee ==
  /\ ledger = "booked" /\ row \in {"finalized", "none"}
  /\ ledger' := "orphaned" /\ row' := "none"
  /\ UNCHANGED <<bundle, bookings, refunds, provider, age, safe>>

\* A callback, a gap in settlement, a deletion, a clock step or no change.
\* No rule promises a retry. This model assumes the atomic sale. It does not
\* cover SQL races, live providers, SumUp, redirects or every possible age.
Next ==
  \/ DeliveryStep \/ RefundStep \/ AdvanceTime
  \/ ReserveStep \/ ReleaseReserved \/ SettleBooked \/ SettleFailed \/ KeepReceipt
  \/ PruneBundle \/ PruneFailure \/ LoseBookingRow \/ DeleteAttendee
  \/ UNCHANGED <<bundle, row, ledger, bookings, refunds, provider, age, safe>>

=============================================================================
