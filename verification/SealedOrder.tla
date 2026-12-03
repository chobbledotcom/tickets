-------------------------- MODULE SealedOrder --------------------------
EXTENDS Apalache, Integers, ModelRules, SealedOrderData

\* This module names one mathematical model. EXTENDS imports integer rules,
\* shared checks and generated facts. A name followed by == defines a rule.
\* It does not assign a value as an application statement does.
\* A checkout is one attempt to pay for an order. A session identifies it.
\* A sealed order is the whole order of a Stripe or Square checkout, kept in
\* the checkout_bundles table. Only the provider holds the token that opens
\* it. A delivery is one provider callback, or one visit of the buyer to the
\* return page. Both read the order and give the same answer.
\* The temporary payment row remembers a reservation or a final result.
\* The ledger is the durable account record of money. A leg is one entry in
\* it. A booking and a refunded placeholder both write legs. A refund for an
\* order that fails its checks writes none.

\* When a session is settled, the sealed order is replaced by a receipt
\* with no personal details. Later the prune deletes the sealed row and the
\* payment row, in two separate bounded batches that run in either order.
\* Callbacks and return visits can arrive at any time, and two can overlap.
\* The bad outcomes: a second ticket, a ticket made from a receipt, a
\* lost-order alarm for a session that is already settled, a lost order of a
\* session that is not settled with no alarm, or a refund without an order
\* or saved recovery work.
\* For example, the webhook books, the receipt replaces the order, the prune
\* deletes it, and a late return visit must not raise the alarm. A refunded
\* session with no leg can lose its row first and keep its receipt. A visit
\* then finds only the receipt. A receipt is written only after a final row,
\* so it shows that the session settled: the visit answers settled, raises
\* no alarm, and never books.
\* scripts/verify-models/sealed-order.ts builds SealedOrderData. It keys the
\* bundle states on BundleRead in src/shared/db/checkout-bundles.ts and the
\* answers on CallbackOutcome in src/features/api/payment-callback.ts.
\* For a delivery with no readable order, the producer executes two
\* production decisions: standingOf in
\* src/features/api/payment-processing/session-standing.ts and
\* callbackAnswerFor in src/features/api/payment-processing/missing-order.ts.
\* The receipt-books control changes receiptServes and models a fresh
\* booking from a receipt. The live receipt replay guard never reserves a row
\* even if classification lets the receipt through.
\* The rows that get a receipt come from settlesSession in
\* src/features/api/payment-processing/index.ts. The producer runs it over
\* the transcribed RESULTS_FOR_ROW table. The decision is production
\* code, but its inputs are copied, not observed.
\* Whether a reservation still claims its session is observed: the real
\* sessionStanding read runs on a reserved row before and after
\* STALE_RESERVATION_MS. A stale reservation claims nothing.
\* The answer for a whole order beside a reserved, finalized or failed row
\* with a live claim is observed: a real callback runs on each row.
\* Two tables are transcribed, not observed. readOrderDeliveries in the
\* producer copies the ledger replay of replaySessionFromLedger in index.ts.
\* RESULTS_FOR_ROW copies one result for each row state. The webhook tests
\* in sealed-order-settled.test.ts and sealed-order-gone.test.ts run those
\* branches end to end. They catch a drift of production from these tables,
\* but the model cannot.
\* The observations in sealed-order-observed.ts run the real prune, attendee
\* delete, standing read, and callback. They use an isolated database and
\* supplied provider answers. They observe no concurrent SQL race or live
\* provider delivery.
\* The retry deadline of each provider comes from the provider windows: how
\* long its checkout takes payment, then the webhook retry window. It does
\* not come from the retention that the prune uses, so a short retention
\* fails RetentionSafe.
\* One order write is outside this model. A SumUp checkout keeps its order
\* in its own sumup_checkouts row, which replaceOrder turns into a receipt.
\* That row has its own prune clock and the SumUp recovery machine, so this
\* model does not cover it.
\* A refunded rejected charge cannot book. keepRejectedOrderReceipt in
\* settled-order.ts replaces its order with a receipt. settleRejectedCharge
\* in rejected-target.ts calls it only after the ghost row and the stored
\* outcome are durable, or when the order cannot read as a booking. A
\* delivery that finds a held row with no stored outcome leaves the order
\* whole, because the holder reads the buyer from it. RejectedReceiptFacts
\* transcribes those rows. The webhook tests in sealed-order-settled.test.ts
\* check them end to end.
\* The proof checks Init against Safety, then checks that each Next step
\* from any state that satisfies Safety keeps Safety. This is induction. It
\* does not prove all production inputs, durable atomicity or completion.

\* One session represents each trace. The clock advances only to sampled
\* ages. The provider determines the last age at which a retry can arrive.
\* Direct database edits and corrupt rows are outside the state space.
VARIABLES
  \* The sealed row. order is the whole order, receipt is the copy with no
  \* personal details, and gone is a row that the scheduled task pruned.
  \* @type: Str;
  bundle,
  \* The temporary payment row. none is absent, reserved is an unresolved
  \* reservation, finalized holds a booking, and failed holds a final result.
  \* refund_pending holds a saved placeholder and a separate refund claim.
  \* @type: Str;
  row,
  \* The durable ledger. unrecorded means no legs for the session. recorded
  \* means at least one leg.
  \* @type: Str;
  ledger,
  \* Number of abstract ticket creations for the session, in whole tickets.
  \* @type: Int;
  bookings,
  \* Remember whether every settled session avoided the lost-order alarm.
  \* This proof flag is not stored. Once FALSE, it stays FALSE.
  \* @type: Bool;
  noFalseAlarm,
  \* Remember whether each missing order avoided a refund without recovery work.
  \* @type: Bool;
  noLostOrderRefund,
  \* Remember whether every lost order of a session that is not settled so
  \* far raised the alarm.
  \* @type: Bool;
  noMissedAlarm,
  \* Remember whether every ticket so far came from a whole order.
  \* @type: Bool;
  noReceiptBooking,
  \* A sampled checkout age in milliseconds, with the actual prune verdict.
  \* @type: $retentionFactsFact;
  timing,
  \* FALSE remembers a bad observation of refund or deletion replay.
  \* @type: Bool;
  replaySafe

\* Compose the rules for values that a step does not change. Each
\* UNCHANGED names variables directly so the checker can assign them.
KeepMissingOrderVerdicts ==
  UNCHANGED <<noFalseAlarm, noLostOrderRefund, noMissedAlarm>>

KeepDeliveryVerdicts ==
  /\ KeepMissingOrderVerdicts
  /\ UNCHANGED noReceiptBooking

KeepBookingState == UNCHANGED <<ledger, bookings>>

KeepOrderState ==
  /\ UNCHANGED <<bundle, row>>
  /\ KeepBookingState
  /\ KeepDeliveryVerdicts

\* Membership in a generated set uses \in. The count domain rejects a second
\* ticket even when a step leaves the ledger label unchanged.
TypeOK ==
  /\ bundle \in BundleStates
  /\ row \in RowStates
  /\ ledger \in LedgerStates
  /\ bookings \in 0..1
  /\ noFalseAlarm \in BOOLEAN
  /\ noLostOrderRefund \in BOOLEAN
  /\ noMissedAlarm \in BOOLEAN
  /\ noReceiptBooking \in BOOLEAN
  /\ timing \in RetentionFacts
  /\ replaySafe \in BOOLEAN

\* A row that holds a booking or a final outcome.
FinalRows == {"finalized", "failed"}

\* A session is settled when its row holds a final result or its ledger holds
\* a leg. This is the read that sessionStanding makes.
\* @type: (Str, Str) => Bool;
Settled(rowState, ledgerState) ==
  rowState # "refund_pending" /\
  (rowState \in FinalRows \/ ledgerState = "recorded")

\* An alarm is false when the session it names is already settled. A receipt
\* also shows the settle, because KeepReceipt writes it only after a final
\* row or after a refunded rejected charge, even when the row and the ledger
\* leg are gone.
\* @type: ($deliveryFactsFact) => Bool;
AlarmsWhenSettled(fact) ==
  /\ fact.alarms
  /\ (Settled(fact.rowBefore, fact.ledgerBefore) \/ fact.bundle = "receipt")

\* A lost order of a session that is not settled must reach the admin. Only a
\* pruned order can be lost: a receipt shows the settle. A reserved row
\* that still claims the session means another delivery is settling it, so
\* a delivery that finds it waits and raises no alarm. A stale reservation
\* claims nothing. Its delivery is lost, so the next delivery must alarm.
\* @type: ($deliveryFactsFact) => Bool;
MissesAlarm(fact) ==
  /\ fact.bundle = "gone"
  /\ ~Settled(fact.rowBefore, fact.ledgerBefore)
  /\ ~(fact.rowBefore = "reserved" /\ fact.claimed)
  /\ ~fact.alarms

\* An alarm requires a retry without a refund. A quiet reply also cannot
\* refund without a whole order. Only the handled path can resume saved
\* refund work, which the model covers separately in ResumeRefund and SafeReplay.
\* @type: ($deliveryFactsFact) => Bool;
RefundsLostOrder(fact) ==
  \/ fact.alarms /\ (fact.refunds \/ fact.answer # "unreadable")
  \/ /\ fact.bundle # "order"
     /\ fact.rowBefore \notin {"failed", "refund_pending"}
     /\ fact.refunds

\* A receipt holds no buyer, so a ticket made from it is wrong.
\* @type: ($deliveryFactsFact) => Bool;
BooksFromReceipt(fact) == fact.books /\ fact.bundle = "receipt"

\* A receipt with no payment row must answer settled without a reservation or
\* a money action, with or without a ledger leg.
\* @type: ($deliveryFactsFact) => Bool;
KeepsRecordedReceipt(fact) ==
  (fact.bundle = "receipt" /\ fact.rowBefore = "none") =>
  (fact.answer = "settled" /\ fact.rowAfter = "none" /\ ~fact.books /\ ~fact.refunds)

\* A ticket and a booked row need ledger legs, because one batch writes them
\* together. A failed row may have none. This law also supplies the
\* induction premise.
LedgerMatchesSettlement ==
  /\ (bookings >= 1) => (ledger = "recorded")
  /\ (row = "finalized") => (ledger = "recorded")

\* A receipt is written after a final row, or after a rejected charge that
\* gave its row back. A delivery that reads a receipt never reserves the row.
\* So no reservation sits beside a receipt. A rejected receipt beside a
\* racing hold breaks this law: the holder would store its ghost from a
\* receipt that holds no buyer. The
\* payment row can go before the receipt does, so a receipt can outlive the
\* settlement of its session. That state is allowed, and no delivery books
\* from it.
NoReservationBesideReceipt ==
  (bundle = "receipt") => (row \notin {"reserved", "refund_pending"})

\* The clock never permits a gone bundle before or at the retry deadline.
RetentionSafe ==
  bundle = "gone" => timing.age > timing.deadline

\* Each refund pass is a real callback on the same saved checkout. The
\* second pass comes after the actual prune. The last pass is a replay.
\* @type: ($replayFactsFact) => Bool;
SafeReplay(fact) ==
  IF fact.scenario = "delete_attendee"
  THEN /\ fact.answer = "settled" /\ ~fact.paymentRow
       /\ fact.bundle = "opened" /\ fact.bookedRows = 0
       /\ fact.refunds = 0 /\ fact.refundLegs = 0 /\ fact.held = 0
  ELSE /\ fact.scenario = "refund"
       /\ fact.paymentRow /\ fact.bookedRows = 0
       /\ fact.bundle = (IF fact.pass = 1 THEN "opened" ELSE "missing")
       /\ IF fact.pass <= 2
          THEN fact.answer = "retry" /\ fact.held = 1 /\
               fact.refunds = 0 /\ fact.refundLegs = 0
          ELSE fact.answer = "settled" /\ fact.held = 0 /\
               fact.refunds = 1 /\ fact.refundLegs = 1

\* All four passes and both provider clocks must be present. The rejected
\* path must write its receipt after a final row with a durable ghost.
Coverage ==
  /\ \E fact \in RejectedReceiptFacts : fact.rowBefore = "failed"
  /\ \A provider \in {"stripe", "square"} :
       \E fact \in RetentionFacts : fact.provider = provider /\ fact.age = 0
  /\ \A pass \in 1..4 :
       \E fact \in ReplayFacts : fact.scenario = "refund" /\ fact.pass = pass
  /\ \E fact \in ReplayFacts : fact.scenario = "delete_attendee"

\* This step accepts the observed answer before it checks the independent law.
ObserveReplay ==
  \E fact \in ReplayFacts:
    /\ replaySafe' := ChecksStillPass(replaySafe, SafeReplay(fact))
    /\ KeepOrderState
    /\ UNCHANGED timing

\* Safety combines the state laws and the verdicts the steps keep.
Safety ==
  /\ TypeOK
  /\ noFalseAlarm
  /\ noLostOrderRefund
  /\ noMissedAlarm
  /\ noReceiptBooking
  /\ LedgerMatchesSettlement
  /\ NoReservationBesideReceipt
  /\ RetentionSafe
  /\ replaySafe

\* Start after checkout and before the first delivery. The sealed order
\* exists, and there is no row and no ledger leg.
Init ==
  /\ bundle := "order"
  /\ row := "none"
  /\ ledger := "unrecorded"
  /\ bookings := 0
  /\ noFalseAlarm := TRUE
  /\ noLostOrderRefund := TRUE
  /\ noMissedAlarm := TRUE
  /\ noReceiptBooking := TRUE
  /\ \E first \in RetentionFacts : first.age = 0 /\ timing := first
  /\ replaySafe := Coverage

\* Select a supplied fact whose bundle, row and ledger match the current
\* state. A reserved row has a fact for a live claim and a fact for a stale
\* one, because time can make any reservation stale. \E means that at least one fact supplies the step. These are
\* checker choices, not instructions that run a callback. Unprimed names are
\* current values. A prime marks the next value. /\ requires every condition.
\* The fact sets the row and the ledger and adds its ticket. A delivery never
\* changes the sealed row. ChecksStillPass keeps any earlier failed verdict.
DeliveryStep ==
  \E fact \in DeliveryFacts :
    /\ fact.bundle = bundle
    /\ fact.rowBefore = row
    /\ fact.ledgerBefore = ledger
    /\ row' := fact.rowAfter
    /\ ledger' := fact.ledgerAfter
    /\ bookings' := bookings + IF fact.books THEN 1 ELSE 0
    /\ noFalseAlarm' := ChecksStillPass(noFalseAlarm, ~AlarmsWhenSettled(fact))
    /\ noLostOrderRefund' :=
         ChecksStillPass(noLostOrderRefund, ~RefundsLostOrder(fact))
    /\ noMissedAlarm' := ChecksStillPass(noMissedAlarm, ~MissesAlarm(fact))
    /\ noReceiptBooking' :=
         ChecksStillPass(noReceiptBooking,
           ~BooksFromReceipt(fact) /\ KeepsRecordedReceipt(fact))
    /\ UNCHANGED <<bundle, timing, replaySafe>>

\* Change only the temporary payment row.
\* @type: (Str) => Bool;
SetRow(nextRow) ==
  /\ row' := nextRow
  /\ UNCHANGED <<bundle, timing, replaySafe>>
  /\ KeepBookingState
  /\ KeepDeliveryVerdicts

\* Change only the sealed bundle.
\* @type: (Str) => Bool;
SetBundle(nextBundle) ==
  /\ bundle' := nextBundle
  /\ UNCHANGED <<row, timing, replaySafe>>
  /\ KeepBookingState
  /\ KeepDeliveryVerdicts

\* A delivery that reads an order and finds no row and no leg reserves the
\* row. This exposes the gap before the outcome. A second delivery in the
\* gap finds the reserved row and takes the held fact. A receipt never
\* reserves: it has no buyer to book.
ReserveStep ==
  /\ bundle = "order"
  /\ row = "none"
  /\ ledger = "unrecorded"
  /\ SetRow("reserved")

PendingReservation == row = "reserved" /\ ledger = "unrecorded"

\* The reserved delivery books. One batch writes the ticket, the legs and the
\* finalized row. This step assumes that atomic boundary. The kept verdict
\* records a ticket made from a receipt.
SettleBooked ==
  /\ PendingReservation
  /\ row' := "finalized"
  /\ ledger' := "recorded"
  /\ bookings' := bookings + 1
  /\ noReceiptBooking' := ChecksStillPass(noReceiptBooking, bundle # "receipt")
  /\ UNCHANGED <<bundle, timing, replaySafe>>
  /\ KeepMissingOrderVerdicts

\* A final refusal can have no ledger. A stored placeholder is not final
\* until its refund work finishes or passes to the durable recovery process.
SettleFailed ==
  /\ PendingReservation
  /\ SetRow("failed")

StartRefund ==
  /\ PendingReservation
  /\ SetRow("refund_pending")

\* Completion keeps the outcome but drops the claim. The money goes back
\* or the durable authority takes over. Both record a payment leg.
ResumeRefund ==
  /\ row = "refund_pending"
  /\ row' := "failed"
  /\ ledger' := "recorded"
  /\ UNCHANGED <<bundle, bookings, timing, replaySafe>>
  /\ KeepDeliveryVerdicts

\* The payment row goes from one of the named states and nothing else
\* changes. The sealed row and the ledger stay as they are.
\* @type: (Set(Str)) => Bool;
RowGoes(fromRows) ==
  /\ row \in fromRows
  /\ SetRow("none")

\* A retryable failure or the stale cleanup releases a reserved row. The whole
\* order stays, so the provider's retry can book.
ReleaseReserved == RowGoes({"reserved"})

\* After the outcome, keepOrderReceipt replaces the order with a receipt. It
\* is a separate write, so a crash can leave the order in place. A replay of
\* the final row writes it again. A supplied fact names each row state after
\* which production writes the receipt. ReceiptFacts holds the rows of a
\* settled session. RejectedReceiptFacts holds the rows after which a
\* refunded rejected charge writes its receipt: a final row with a durable
\* ghost, or no row when the order cannot read as a booking.
KeepReceipt ==
  \E fact \in ReceiptFacts \cup RejectedReceiptFacts :
    /\ fact.rowBefore = row
    /\ bundle = "order"
    /\ SetBundle("receipt")

\* The clock stays in the same provider's sampled ages and never goes back.
AdvanceTime ==
  \E sample \in RetentionFacts :
    /\ sample.provider = timing.provider
    /\ sample.age >= timing.age
    /\ timing' := sample
    /\ KeepOrderState
    /\ UNCHANGED replaySafe

\* The production cleanup facts enable deletion. Safety checks the deadline
\* separately, so an early deletion can fail the proof.
PruneBundle ==
  /\ bundle # "gone"
  /\ timing.removed
  /\ SetBundle("gone")

\* The final row can go by either supported route. The cleanup clock starts
\* no earlier than checkout. That age is a lower bound, not the per-row
\* timestamp. The attendee delete has no age requirement, but cannot remove
\* a row with active refund work. The ledger remains in both cases.
DeleteRow ==
  \/ /\ timing.mayPrunePaymentRow
     /\ RowGoes(FinalRows)
  \/ /\ ledger = "recorded"
     /\ RowGoes({"finalized"})

\* Next defines the allowed actions, unlike Safety, which describes one state.
\* \/ offers alternatives. UNCHANGED permits delay. No rule requires an
\* enabled action to occur, so completion is not proved.
Next ==
  \/ DeliveryStep
  \/ ObserveReplay
  \/ AdvanceTime
  \/ ReserveStep
  \/ SettleBooked
  \/ SettleFailed
  \/ StartRefund
  \/ ResumeRefund
  \/ ReleaseReserved
  \/ KeepReceipt
  \/ PruneBundle
  \/ DeleteRow
  \/ /\ KeepOrderState
     /\ UNCHANGED <<timing, replaySafe>>

\* The samples do not prove actual delivery or task timing. They use the
\* provider limits and the local cleanup clock. The model assumes the
\* booking batch is atomic and does not prove that any callback arrives.
=============================================================================
