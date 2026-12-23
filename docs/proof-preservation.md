# Proof preservation audit

Compare the models at `76808d05d` with the current tests and specifications.
The five sections cover 30 retired models. They also account for the three shared helpers.
Each entry names the observations, actions, limits and former controls.
A control name identifies the fault, not a claim that the new test still runs the old injector.

- **Preserved:** the replacement checks the same useful claim in the stated domain.
- **Strengthened:** the replacement also exposes a defect that the previous evidence can miss.
- **Redundant:** another check covers the claim, or a direct assertion makes proof bookkeeping unnecessary.
- **Theatrical:** the model assumed the answer or did not observe the production defect.

A test of selected histories does not prove every order of operations.
The [verification standard](model-verification.md) gives the requirements for new evidence.

## Changes to the four active models

Each active model compiles from a controlled-English specification under `verification/*.model`, backed by the `Translator` conformance suite.

- `SealedOrder` keeps the cumulative ticket and refund counts after either temporary record goes.
  The callback examples use Stripe fixtures. `DeliveryStep` uses those observations with either provider clock.
  Only the retention observations also cover Square. The model does not establish Square callback behaviour.
  The [replay evidence](#bookingreplay) explains which refund steps the model combines.
- `SubscriptionLifecycle` checks each command at its own source state. The subscription section explains the separate checks on every observation.
- `TwoWorkers` uses two slots for concurrent refund runs. A completed slot can start again while a displaced run retains its old claim.
  `claimAttendeeRows` in `src/shared/db/payment-claim/take.ts` allocates a new command id on each call.
  The model compares distinct identities, not UUID generation. The same live invocation cannot acquire a second claim under its own id.
  `test/scripts/verify-models/models/two-workers/model.test.ts` checks repeated acquisition and the command, time and phase separately.
- `NotificationFlagLease` checks real writes for email colour 2 and webhook colour 1.
  `test/scripts/verify-models/models/notification-flag-lease/model.test.ts` checks claims, returns and accepted sends.
  The two recoveries can hold different sides. The model permits a combined return only for one holder.
  It assumes that the caller returns only sides that it still holds. The restore action has no separate caller identity.
  For the selected attendee, `restorePendingFlagStatement` tests only that the flag is zero. It does not check ownership.

## Payments and checkout recovery

The machine test paths below start at `test/shared/payment/` unless they start with `test/`.
Each model allowed a pause. No model guaranteed a reply or an eventual retry.
The tests cover the stated cases, not all provider data or concurrent writes.

### JointState

`paymentModel` paired one payment row with one refund authority for one provider reference.
It started at `free` without a reference or authority.
It allowed repeated reference attachment and either order of row and authority steps.
Deletion stopped both machines.

- **Preserved.** `row-machine-spec.test.ts` checks nine events on 13 examples across nine states.
  `row-machine-spec/graph.test.ts` checks claim, review and account work against the stored flags.
  `refund-machine-spec.test.ts` checks 15 events on 28 examples across nine states, plus refusals.
  The model added `absent` and a synthetic move to `ready`.
- **Theatrical as a database guarantee.** `RowStep` required a reference for a claim. `AuthStep` required one for every authority.
  `Delete` used the same `PrunableStates` as its law. None tested a write.
  `test/test-utils/payment-seam.test.ts` checks a claim before authority creation.
  It also checks a callback before any attendee row, then a claim and two retries.
  Equal reference text at Square and Stripe must identify separate charges.
  `observePaymentSeam` retains bad writes even after release or index repair.
- **Strengthened.** `refund-machine-spec/graph.test.ts` checks each exit. Only `arm` and `replay` enter `send_armed`.
  Owner choices and proof of no send cannot arm a request.
  The graph separates keyed, keyless and expired requests. `test/shared/provider-refunds/send.test.ts` also checks simultaneous requests and a crash after the first write.
  `refund-authority/state.test.ts` rejects keyless, wrong-key and late retries.
  `test/test-utils/payment-seam.test.ts` compares provider requests across claim release at 24 hours and one millisecond before it.
  One millisecond later Stripe requires an owner decision.
- **Strengthened.** `refundLifecycleFor` permits deletion only after local records, unless no authority exists.
  `test/shared/db/payment-admit-move.test.ts` and `test/shared/db/prune/payments.test.ts` check separate row and charge holds.
  `test/features/admin/refunds/provider/claim-lifecycle.test.ts` tries deletion between an uncertain send and settlement.
  The old model assumed one unique index. It tracked neither amounts nor concrete request keys across steps.

Control `a corrupted refund edge` — **strengthened**. The old control flipped `requestKept`.
`expectSendAuthority` compares the whole request. The seam tests inject a different generation, identity or deadline and a late send.

### PaymentReview

**Preserved.** `review-machine-spec.test.ts` checks all 25 attempts: five events on an empty slot and two reasons each for open and seen cases.
Only an empty slot opens an unseen case. Acknowledgement keeps its identity and reason.
Refusals leave the case intact. Only matching evidence retires either status. No event declares a money move.
`review.test.ts` checks the evidence names.

**Strengthened.** `reviewDataFor` assumed the evidence. These tests check the decisions under `test/features/admin/refunds/`:

- `readiness-run/shared-reference.test.ts` requires a unique reference.
- `refresh/review.test.ts` checks a partial return and a complete ledger post.

The slot guard does not describe every row update.
`row-transitions.test.ts` checks that `settledRowState` preserves the same reason but gives a different reason a fresh case.

Control `changed review case identity` — **strengthened**. The slot test compares actual ids before and after acknowledgement for both reasons.
`test/shared/db/payment-review.test.ts` rejects a stale form for a new case of the same reason and checks replay and rollback.

### SumupRecovery

**Preserved.** `sumup-recovery-machine-spec/machine.test.ts` and `graph.test.ts` check five row shapes against creation and eight checks.
Only `staged` lacks an id. `waiting` means unknown money. `owed` means paid money without a final account.
Both retain a check and resist age cleanup. Only `staged`, `unpaid` and `finished` permit age cleanup.
`expectedAfterCheck` requires a retry after an unavailable or unreadable answer.
A conflict or unsettled payment requires `owed`. A completed settlement or ticket requires `finished`.
After paid evidence, the machine refuses pending and unpaid reports. Neither final answer can change.

**Strengthened.** `sumupDataFor` omitted refusals and treated age as a flag.
`test/integration/server/sumup-recovery/prune.test.ts` checks old rows in every state and repeated cleanup.
`recovers.test.ts` there covers a lost callback, repeated checks and late writes.
`test/shared/db/sumup-recovery.test.ts` checks the queue and write conditions. The tests assume provider evidence, not a task schedule.

Control `lost checkout identity` — **strengthened**. The control negated reader agreement but kept the id.
`graph.test.ts` checks the exact id across checks and rejects each invalid state and id combination through `recoveryNodeOf`.

### SquareLinkEnd

**Preserved.** `square-link-end-machine-spec/machine.test.ts` and `graph.test.ts` check four states and eight events, with refusals and no money moves.
Creation takes `unwritten` to `pending`. A claim takes `pending` to `ending`. Both stored states stay in the queue.
An expired lease or inconclusive reply restores `pending`. Payment can remove a free handle. `gone` has no exit.
`test/shared/square/link-end.test.ts` covers all eight reply classes from `squareDataFor`.
Only cancellation, absence or paid evidence permits removal on reply.

**Strengthened.** `test/shared/db/prune/square-retention.test.ts` advances one clock from creation across both sides of native expiry and the retry deadline.
It checks the exact limits and one millisecond either side. The ten old age labels included equal retention and margin times.
The test assumes a 180-day lifetime and the configured webhook window. It checks real cleanup before and after a paid reply.
`test/integration/server/webhooks/square.test.ts` runs the expiry task and a later callback in both cleanup orders for released text.
A paid reply alone does not establish local settlement.

Controls:

- `a payable link without its handle` — **strengthened**. The graph rejects a claim to `gone`. The retention test checks the actual leased row and a stale reply.
- `lost answers before Square settlement` and `answers kept after the Square retry deadline` — **preserved**. The retention test opens the sealed order through the deadline from link attachment, then checks absence.
- `released text lost inside the retries after the link end` and `released text kept after its retries and payments retention` — **strengthened**.
  The same test checks early and delayed replies. Text survives through both limits and disappears one millisecond later.

### BookingReplay

`deliveryFor` crossed three ledger outcomes with three row states for one session and zero or one ticket.
`test/shared/session-ledger.test.ts` preserves the classifier checks.
The duplicate and refund verdicts were **theatrical** as callback evidence. The producer supplied the ticket effect and always set `refunds` to false.
The initial state had no path to `orphaned`.

**Redundant for sealed orders.** `SealedOrder` checks the compatible pairs through `settlePaymentCallback` for one 600-pence Stripe ticket.
A final success requires a live owner. No valid final success pairs with `unrecorded` or `orphaned`.
`observeDeliveries` in `scripts/verify-models/models/sealed-order/deliveries.ts` covers 30 compatible sources.
It includes a price rise to 900 pence, the exact hold limit and one millisecond past it.
`deliveryCoverage` and `deliveryLaw` check the alternatives and their effects.
`wholeOrder` and `orderSafety` relate the sale to its history across reservation, release, settlement, row loss and attendee deletion.
It assumes an atomic sale. `test/shared/db/processed-payments/staleness.test.ts` checks actual stale cleanup.

**Different refund boundary.** The former `SealedOrder` action `StartRefund` took `reserved` to `refund_pending`. It did not belong to `BookingReplay`.
`observeRefunds` in `scripts/verify-models/models/sealed-order/refunds.ts` observes four callbacks on one failed checkout.
`test/scripts/verify-models/models/sealed-order/model.test.ts` checks the results:

1. The first refusal takes `none` to `refund_pending` with a held claim.
2. After cleanup removes the order, another refusal leaves that claim intact.
3. Completion takes `refund_pending` to `failed` with one refund of 600 pence.
4. Replay leaves the refund count at one.

`RefundStep` matches the observed inputs. It does not expose `reserved` as a separate step within the first callback.
`ReserveStep` still permits a reservation, but the model cannot insert another event on the former `reserved` → `refund_pending` path.
Induction checks the pending state. It does not establish that both versions permit the same histories.

**Strengthened for legacy orders.** `test/integration/webhook-price-signature-trusted-and-mismatch.test.ts` checks the owner and unchanged sale and payment legs after cleanup and another delivery.
A fresh hold returns 409. A stale hold permits repair despite a price change.
A deleted listing leaves no ticket to recreate. The handler records a terminal refusal, which the old model omitted.

Controls `a duplicate booking` and `a refund after temporary-row deletion` — **strengthened**.
`observeFaultyReplay` adds a place or requests a refund before readback.
`test/scripts/verify-models/models/sealed-order/control-history.test.ts` checks both effects on a live sale without its temporary row.
The legacy webhook tests count tickets and refund calls independently.

## Subscriptions

Test paths below start at `test/shared/subscriptions/`, except for the active lifecycle model.
`withModelDb` uses a local copy of the production schema.
The examples assume truthful Stripe replies and atomic database commits.
They do not prove network behaviour, all concurrent orders or eventual retries.

### SubscriptionRules and the lifecycle boundary

**Preserved.** The helper had no state, actions or controls.
`records/facts.ts` classifies all eight words independently of the production machine.
Only `canceled` and `incomplete_expired` mean an end.
`assertScenario` in `records/records.test.ts` checks the classification against the actual guards.

**Strengthened.** The old `MoveLaw` inspected every observation, even if its start broke `StateSafe`.
`CommandStep` now requires the same start.
`test/scripts/verify-models/models/subscription-lifecycle/model.test.ts` enumerates both commands, three replies, both sets of eight statuses and three paid/recorded pairs.
It checks the positions and inputs of all 1,152 observations.
Of these, 264 start with an ended row that disagrees with the provider or lacks a payment. The safety premise excludes those starts.
`expectedMove` and `expectedOutcome` check every call count, both statuses, ledger counts and the exact answer without a state guard.
`observeLifecycleHistory` tests both command orders across an invoice refusal on one row.
The active model retains the separate claim about successive provider changes and commands.

### SubscriptionCancellation

`cancellation/owner.test.ts` checks `Coverage` by identity for 28 owner calls and 384 guarded writes.
`cancellation/checkout.test.ts` checks 39 deliveries across 31 checkout cases.
`OwnerStep`, `WriteStep` and `CheckoutStep` selected complete observations.
The producer, not the order of those selections, carried the database across deliveries.
The tests check each result:

- `SafeOwner`: `cancelOwnerSubscription` keeps the plan and targets the original subscription.
  The answer distinguishes a confirmed end, a refused invoice read, no end and an exception.
  Zero or two final invoices yield zero or two distinct groups of 600 each.
  A stale status permits money. A change to any of four identity fields blocks the write, even without money.
  A sale failure must roll back the status and all legs.
- `SafeWrite`: `statusWrite` runs for six live snapshots and every pair of stored and target statuses.
  An end can replace any live status. A live target needs the original status.
  The test checks both the affected count and the stored result.
- `SafeCheckout`: `settleRejectedSubscription` and `finishPlaceholderRefund` must confirm the end before a refund.
  An end at checkout needs no call. A valid failed order keeps its zero-place monthly plan.
  A named charge needs its claim. The test checks the charge reference, refund order, authority and ledger.
  A booked row, orphan sale, occupied callback or foreign order permits no cancel or refund.
  `retry`, `placeholder`, `ledger-interrupted` and `anchorless` each run three deliveries on one database.
  The tests distinguish a held claim, a returned 600-unit refund still due locally and one complete refund.

**Preserved.** The tests check the original answers, provider calls, invoice groups and rows, not copies with a fault added after the read.
The names below identify former controls. These tests do not claim a checker trace.

- `cancellation/owner.test.ts` and `cancellation/checkout.test.ts`: `cancellation sent to another subscription`, `owner fallback read sent to another subscription`, `owner invoice read sent to another subscription`, `failed checkout fallback read sent to another subscription`.
- `cancellation/owner.test.ts`: `cancelled answer on a live row`, `local end without final returned money`, `zero-renewal cancellation bypasses booking identity`, `ended status overwritten by a stale live write`.
- `cancellation/checkout.test.ts`: `refund before confirmed external end`, `anchorless retry lost its retained plan`, `duplicate failed checkout refund on replay`, `false local refund completion`.
- `cancellation/owner.test.ts` checks the exact owner list and the result of `owner-final`: `missing owner cancellation evidence`.

### SubscriptionCheckout

`checkout/flow.test.ts` checks `IdentityCoverage` and `Coverage` with explicit case and row identities.
The three steps inspected separate results. None consumed the previous selection.

- `AdmissionStep` and `AdmissionLaw`: ten shapes across Stripe, Square, SumUp and no provider.
  Both gates permit ordinary orders. Only Stripe permits one independent subscription line, even with a deposit, extra ticket or two places.
  Only the order gate rejects a zero total on that line.
- `RequestStep` and `RequestLaw`: `createCheckoutSession` and `retrieveSession` cover five UTC dates across eight statuses.
  Three intervals and three tax modes occur. Literal dates include month ends and leap days.
  The test checks both first lines, VAT, one whole-plan renewal, trial time, metadata, read targets and the first paid intent.
- `PlanStep` and `PlanLaw`: `withSubscriptionPlan` and `buildCapacityCheckedInsert` write six rows per example.
  The 40 requests and three local zero-place plans give 516 observations before and after price, interval and tax edits.
  Local amounts are 0, 3 and 9,007,199,254,740,000. They do not imply Stripe acceptance.
  The test compares each identity and all five plan fields, even for ordinary, package, child and other-person rows.

**Theatrical.** The producer invented `request_N` for `request /= session`.
The replacement checks the actual session read and returned id instead.

**Preserved.** The provider and shape lists in `checkout/flow.test.ts` catch `missing-refused-outcome` and `unsupported-order-admitted`.

**Strengthened.** `checkout/boundaries.test.ts` varies the provider reply, with a different amount, invoice, subscription or listing.
`checkout/flow.test.ts` checks the requests and the stored plan fields on every clean example.

- Request lines: `extra-recurring-line`, `wrong-recurring-quantity`, `wrong-recurring-interval`, `wrong-recurring-amount`, `wrong-recurring-time`, `wrong-request-listing`.
- First charge: `missing-one-time-line`, `wrong-initial-amount`, `wrong-initial-quantity`, `wrong-ordinary-initial-line`, `wrong-subscribed-initial-line`.
- Session: `wrong-first-invoice-reference`, `wrong-invoice-read`, `wrong-subscription-read`.
- Stored plan: `missing-booking-outcome`, `wrong-booking-attribution`, `rewritten-plan-amount`, `wrong-plan-id`, `wrong-frozen-vat`, `wrong-plan-interval`, `wrong-plan-status`.

### SubscriptionRecords

`records/records.test.ts` checks `OperationCoverage` across eight operations, eight statuses plus ordinary rows, and quantities 0, 1 and 3.
Two extra cases give 218 attempts on two people and three offers.
`OperationStep` and `ProjectionStep` shared only a verdict.

- `assertScenario` checks `Permitted` and `ExpectedShape` independently of the producer.
  `applyAttendeeAtomicEdit`, `deleteAttendee` and validated merges cannot discard a live plan.
  An ended or ordinary row can go. The attendee and listing guards must agree.
- `assertScenario` and `assertStage` check `OperationLaw` and `PreservedPlan`.
  They compare row counts, identities, quantity, five plan fields and money.
  A copy needs a new id. A successful merge can repoint the attendee accounts.
  A live row after an admitted delete preview blocks the writer.
  A late merge fault must undo the person, row and ledger writes.
  Validation must precede apply. The test assumes the same diff and choice in both calls.
- `projectionFacts` checks `ProjectionCoverage` and `ProjectionLaw` against 25 dated rows across three intervals.
  List and single reads must agree. Three rows share a provider id.
  Both reads must reject each of four absent or invalid interval and status values.

**Preserved.** The exact operation list, delete preview and ordered projection catch `missing-required-record-domain`, `delete-race-without-admitted-preview` and `duplicate-projected-booking`.
A separate SQL example adds a distinct row with the same provider id, not a duplicate of the same row id.

**Strengthened.** `records/records.test.ts` checks complete snapshots on refusal and the actual writes on success.
These assertions cover the former faults:

- Refusals: `lost-live-plan-delete`, `lost-live-plan-merge`, `lost-live-plan-remove`, `partial-refusal`, `partial-refusal-money`.
- Separate merge columns: `wrong-preserved-plan-identity`, `wrong-preserved-plan-amount`, `wrong-preserved-plan-tax`, `wrong-preserved-plan-interval`, `wrong-preserved-plan-status`.
- Projection: `misattributed-projected-booking`, `omitted-quantity-zero-booking`.

### SubscriptionRenewals

`renewals/renewals.test.ts` covers 21 scenarios, 25 attempts and 129 invoice observations, not all possible invoice histories.
`InspectPass` carried the status and pass index, not ledger state.
The tests compare the first commit with the next snapshot and the actual prior legs for all four two-pass cases.
These cover exact replay, a changed amount, a retry after rollback and a final owner cancel.

- `Coverage`, `ReadCoverage` and `InspectReads`: each input attempt needs one result and one read of its own subscription, even on refusal.
- `AttemptSafe` and `LegsSafe`: `assertRenewals` in `renewals/laws.ts` checks `recordObserved` and the final owner call.
  Only positive home invoices after checkout post. Examples include manual, update, threshold and unknown reasons.
  Cash must equal sale plus VAT. Each positive role needs one exact leg with its accounts, group, reference and paid time.
  The 100-invoice case requires 100 groups and 300 references. Older invoices lie outside this test.
  A stale status cannot reopen an end. A change to any of four identity fields blocks the post.
  A refused read, conflict or failed sale must preserve the row and prior legs. Other groups must not change.
- `InspectArithmetic`: eleven `renewalTax` examples compare with independent `BigInt` half-up ratios, from zero to near the safe integer limit.
- `InspectJoins`, `JoinCoverage`, `JourneyLaw` and `FailedJoinLaw`: one monthly plan for two places survives edits, renewal and cancellation.
  The test follows 1,202 units with 200 VAT and a last invoice of 303.
  Three failed checkout deliveries retain one zero-place row and the original charge through refusal, refund and replay.
  These are component calls, not HTTP delivery tests.

**Preserved.** `renewals/renewals.test.ts` checks the input and read lists, literal ledger examples, arithmetic and both journeys:

- `missing-renewal-scenario`, `missing-renewal-attempt`, `missing-renewal-currency`, `missing-renewal-arithmetic`.
- `duplicate-provider-read`, `missing-provider-read`, `wrong-renewal-subscription-read`.
- `foreign-renewal-currency-accepted`, `replaced-booking-accepted`, `partial-renewal-status-commit`, `wrong-exact-renewal-tax`.
- `rewritten-joined-plan`, `wrong-joined-trial-time`, `broken-failed-checkout-identity-join`.

**Strengthened.** `renewals/boundaries.test.ts` checks a refused invoice read after a successful payment. The prior payment and live status must survive.
`assertRenewals` checks actual leg counts, accounts, times, cash and VAT against the invoice inputs.
This covers `wrong-renewal-attendee`, `wrong-renewal-listing`, `wrong-renewal-paid-time`, `wrong-renewal-cash`, `duplicate-renewal-cash-leg` and `corrupt-stored-renewal-vat`.

**Redundant.** Model-only indices, retained verdict flags, pauses and independent inspection orders add no other database histories.
Direct assertions cannot erase an earlier failure. The tests do not reproduce the retired checker or its reduced control scopes.

## Prices, tax and ledger records

Test paths in this section start at `test/shared/` unless they start with `test/`.
The former producers and their tests had the same base names under `scripts/verify-models/` and `test/scripts/verify-models/`.
The checks below target the production calls, not the text of the former fact tables.
Pauses, proof flags and checks for absent control victims are redundant without those tables.
None of these checks establishes provider truth or eventual progress.

### CheckoutComposition

`checkout-composition.ts` supplied 13 orders with zero to two passes and no order fee.
`PassStep` checked each pass in order. `FeeStep` checked the final totals once.
The six terms of `ComposedChange` did not exercise six passes.
The producer used the application rules for scope, price changes and allocation. Its unit facts lost the listing identity.

**Strengthened.** `checkout-pricing/composition.test.ts` calls `priceCheckout` and `ticketPaymentBreakdown`.
The fee-free cases retain all 13 price examples. `expectComposition` checks every prefix of eight passes with a 5% fee.
`expectCharge` checks the original scope, signed change and quantity for each rule.
Fixed amounts, percentages and multipliers can add, reduce or leave prices alone.
`expectScopedDiscount` compares each cart item with exact shares, even for two paths to one listing.
The ticket lines and extras must equal the charge. The charge plus the balance must equal the final subtotal plus one fee, if due.
Deposits cover zero, fixed, per-ticket, 10% and 101% requests. These examples assume GBP and no tax, not a provider charge or ledger write.

- `a compounding modifier` — strengthened. Two 10% discounts each take 200 from a base of 2000.
- `an overshooting discount` — strengthened. The last pass can remove only 360 from the second listing. The 1024-unit scope also tests both adjacent amounts.
- `a stale fee-basis fact` — strengthened. The old producer reconstructed a basis. The test requires the actual fee of 80 after both discounts, not 100.

### LargestRemainderSplit

`largest-remainder-split.ts` supplied floors and eligibility, not allocator results. `AwardStep` allowed any eligible order, once per part, for up to six parts.
`StrandStep` exposed a positive remainder with no recipient. The proof assumed correct floors and enough eligible recipients.

**Strengthened for the selected splits.** `largest-remainder.test.ts` retains all 13 production examples, even the `-0.5` amount outside the 12 integer cases.
They include zero amounts or weights, fractional weights, deposits, tax and a product beyond safe integer precision.
`expectSplit` checks the total and caps. `test/test-utils/exact-money.ts` uses integer division and ranks eligible parts by exact remainder, priority and index.
`expectEighths` checks every ordered triple of non-negative weights with sum eight for amounts zero through nine.
The arbitrary award order is redundant for this deterministic function. These tests do not prove all ties. Issue [#3644](https://github.com/chobbledotcom/tickets/issues/3644) covers unequal floors for `[1, 4, 1]` and amount four.

- `an award past its cap` — strengthened. The larger remainder cannot raise 666. The other part must reach 1334.
- `a stranded owed unit` — preserved for feasible caps. With insufficient room, the separate exhausted-cap case requires `[1, 2, 1]` for five units. It does not claim conservation there.
- `negative outstanding money` — theatrical as an initial fault. The producer invented minus one for a zero request. The real zero request returns only zeros and calls neither hook.

### RefundReversal

`refund-reversal.ts` used four ledgers. `FirstPlan` checked all four. `ReplayPlan` reused facts from one second plan on the mixed ledger.
The group rule required provider cash, no operator money and either cash alone or a zero group balance.
It did not govern every whole-account refund. A separate balance payment can settle a debt across groups.

**Strengthened.** Under `refund-ledger/plan/`, `whole-account.test.ts` checks `computeAttendeeRefund` before and after `recordAttendeeRefund`.
A paid order with two equal sales sits beside a deposit of 1000 on a sale of 3000.
Only the paid order reverses. The tests also cover provider cash alone and a separate balance payment.
`partial.test.ts` checks an adjustment and an unknown session. The tests compare exact sets for recorded, unrecorded and review references.
Review is a subset of unrecorded here. The old `ReferencePartition` gave each input a label by construction.
The examples assume that the provider returned the named references, not that concurrent requests cannot overlap.

- `an operator-money reversal` — strengthened. `partial.test.ts` checks both settled and part-paid groups, the complete account before and after, and no error fallback.
- `a non-inverse refund leg` — strengthened. `refund-ledger/helpers.ts` checks the amount and both ends on plans and stored transfers. `ledger/reverse.test.ts` rejects wrong amounts and directions.
- `an unpaired refund leg` — strengthened. `expectExactRefund` requires one refund reference per original and the correct physical group. `tax-chains.test.ts` checks two corrections and an incomplete reversal.
- `a double refund record` — strengthened. The mixed ledger yields an empty replay plan. Reverse reference order leaves all transfers intact. Tax replay adds no assessment.

### VatLedger

`vat.ts` checked initial arithmetic and each `VatStep`. Only the active or refunded label linked one attempt to the next.
`tax/ledger.test.ts` keeps all 980 representatives: five bases, seven held policies, seven independent settings, revisions zero and two, and both states.
`assertTaxEvent` runs all 15 events per representative. The four sale actions each have a stale variant.

**Strengthened.** `assertAssessment` checks totals, tax, identities and income per line, charge and modifier with exact integer arithmetic.
A change to the site policy leaves old sales alone. A save uses the current policy. Charge edits and additions keep the sale policy.
Only a real change or the first refund advances the revision. A refund retains the assessment and closes the sale.
The two-charge sequence carries actual results through a repeat edit, stale save, policy changes, repeated save and refund.
`tax/machine-spec.test.ts` checks a policy round trip. `movesMoney` is a declaration, not evidence about network calls or legal compliance.

- `a changed historical assessment` — strengthened. `assertTaxEvent` compares the complete sale. `refund-ledger/plan/tax-chains.test.ts` compares stored revisions across a policy change and refund.
- `a charge change on a refunded sale` — strengthened. Both charge actions must throw the correct error and preserve the input. The tax chain test also submits the edit form.

### ServiceCostLifecycle

`service-cost.ts` started at 25 on account `cost:3` or `business_cost:9`, with separate dates and original ids 7 and 17.
`Change` and `Replay` matched the original id, amount and newest transfer id.
`db/attendees/servicing/service-cost-history.test.ts` checks both accounts through `25 → 40 → 25`, another rise, and reversal after each original prefix.
It also checks one and the largest safe integer. The plans assume valid amounts and newest-first histories. The test supplies fresh ids, with gaps for business costs.

**Strengthened.** `assertHistory` derives each signed entry from the plan and compares `serviceCostBalance` with the target and newest id.
`assertFormGuards` checks repeats and refusals for absent, future and old revisions. `checkReplay` varies the event, amount, note, listing and date separately.
`ledger-editing.test.ts` in the same directory checks real writes, a stale form after the amount returns, reversal and a later receipt.
`ledger-idempotency.test.ts` checks reference lookup and deletion. These examples do not cover every edit sequence.

- `a short original charge` and `a short correction` — strengthened. `entryFor` checks each amount and direction before the balance check.
- `a correction on the edit date` and `a reversal on a different account` — preserved. `assertHistory` checks the original date and memo link. `entryFor` checks both accounts.
- `a correction without a new revision` and `an old form after the amount returns` — strengthened. The database test requires a newer id and refuses the original form at 25.
- `a new charge after reversal` — strengthened. Fresh and old forms cannot restore 25. The stored history gains no transfer.
- `a replay after event deletion` and `the original amount after reversal` — strengthened. A lost event fails the replay check. A later date still returns zero and the original date.

### InvoiceFlow

`invoice-flow.ts` tested both invoice numbers for each of the 15 possible pairs of statuses with at most one open invoice.
`AttemptStep` matched both statuses. Each refusal had to preserve both rows. A draft needed a free number and a current positive balance.

**Preserved.** `db/invoices/flow.test.ts` checks the production writes on the same domain, with real balances of zero, one and two pence.
It checks each response and both stored results directly. A database error fails the test. It does not count as a refusal.
Settlement targets the open invoice for the customer, not a number of the operator’s choice.
Cancellation of an absent number must fail. If neither invoice is open, settlement must change no rows.

- `a second open invoice`: an open invoice blocks a draft for the other number.
- `a reopened invoice`: a second cancellation fails. Paid and cancelled rows stay closed.
- `a stale invoice amount`: the draft must match the positive balance. A change in either direction blocks the insert.
- `a taken invoice number`: a paid or cancelled invoice keeps its number even when no invoice is open.

**Strengthened.** `db/attendees/balance.test.ts` checks both number orders and a second customer.
It tests a payment before the insert and a replacement after cancellation.
Only the exact payment closes the replacement. A later charge permits another invoice without a change to either closed row.
`db/invoices.test.ts` also cancels the replacement and checks that the first closed row stays intact.
`test/blackbox/bookings/invoice-races.test.ts` checks conflicts at the request boundary.
These cases do not prove all amounts or concurrent schedules.

## Ticket edits, admission and admin windows

### AttendeeCapacity

- **Strengthened.** `test/shared/db/attendees/capacity/booking-rules.test.ts` checks two undated listings with limits 3 and 2. `customerEdit` tries each `lineStatementFor` write alone, rolls it back, then runs `buildAttendeeEditBatch`. The tests compare affected rows and guard choices with each expected commit or refusal. They check exact holds, package paths, row identities, place totals and ticket counts. This covers `NoOverfill`, `NoPartialCommit`, `RefusalKeepsRows`, `CommittedHoldsLine` and `PreserveOnlyCommits` for those edits. Cases include a zero-place row, an inactive listing and a removal before an increase and a failed insert.
- **Strengthened.** `serviceEdit` calls `updateServicingEvent`. Each test pairs its result with the database before and after the batch. This replaces `ServiceCoverage` and `ServiceEditOK` without a join by name. A save must replace the encrypted details and set the requested name, date and holds. Release can leave no holds. A rival can change the date, holds or whole event after preflight. It can also save identical details, change and restore them, delete the event or take places. Refusal must keep the rival's result. A stale save takes priority over a capacity loss.
- **Preserved controls.** `removeCustomerLines` with the service rule gives a customer the service exception and exposes the lost last line (`emptyCustomerData`). The default `applyAttendeeAtomicEdit` must return `no_lines`. `releaseWithDetachedGuard` runs the real guard before a rival changes and restores the event (`earlyGuardData`). The stale release then erases both holds. The intact batch must refuse the same release despite equal visible revisions.
- **Strengthened controls.** The package insert test refuses four places against three (`overfillInsertData`). The two-insert test checks both the refusal and the absence of a partial commit (`partialCommitData`). The `capacity` case checks that no earlier service insert survives (`lostRollbackData`). The release test checks the stored date and the date that staff read (`lostServiceDateData`). A trigger also forces a separate insert error after the first write.
- **Redundant.** `BatchStep` copied independent results into an initially empty snapshot. No later edit read that snapshot. The tests assume fresh ciphertext per save and one service hold per listing. They do not cover every schedule, dated limits or the sibling updates in #3645.

### SharedGroupCapacity

- **Strengthened.** `test/shared/group-capacity.test.ts` crosses absent limits, 0–5, 10 and the largest safe integer. `sharedGroupCapacity` and `sharedGroupRemaining` must ignore tighter groups that only one listing uses. It also checks no common group and different minima across several shared groups. An absent free count need not mean a missing date.
- **Strengthened controls.** `ticketsThatFitInPool` must equal exact integer division by two, not just avoid overfill (`overfillCapacityData`). `parentAndChildFitGroup` must refuse either known limit below two, even without a free count (`dateLessSoldOutPairData`). The zero limit here describes a map entry. The database supplies only positive caps.
- **Theatrical as a sale.** `SellStep` started at zero sales and required two free places before it subtracted two. Five places permitted at most two pairs. A missing count gave it zero. It never called a sale operation. `shared places at the SQL boundary` in `test/shared/db/attendees/capacity/booking-rules.test.ts` checks real two-line inserts at limits 1–3. It checks both group balances after success or rollback. This does not cover arbitrary child choices or concurrent sales.

### DoorScan

- **Strengthened.** `test/features/admin/door-scan.test.ts` checks `decideScan` at all counts 0–3 for the party and 0–1 for the guest. `expectPicks` covers a single party row and every split of prior admissions across rows of two and one. It tries no pick and picks 1–5, for one listing and for all. The assertions require the exact rows, units and balance. They include the first scan, the move to the guest, and exhaustion.
- **Strengthened controls.** A pick of five with two already in must admit one, not two (`corruptDoorScanData`). A pick of one after one admission must add one, not take it back (`takeBackDoorScanData`). A refund must block admission alone and drop out of a mixed pick (`refundedAdmissionDoorScanData`). The tests also put ID and No check-in before quantity. `test/features/admin/scan-decision.test.ts` covers force and an empty ticket.
- **Redundant.** `AdmitStep` matched one prior count and copied one result. It split a group decision into separate facts. Exact positive increments within each balance imply `SafeAdmission` for each such step. `test/features/admin/scanner/group-door-quantity.test.ts` also scans again after partial admission. The decision assumes valid rows and staff answers. It does not prove identity or concurrent write safety.

### HiddenAnswers

- **Strengthened.** `test/shared/db/questions/attendee-answers/hidden.test.ts` covers one line and one question. The model starts with two tickets and Amy in both tables for the second ticket. Quantities 1–2, current text absent/Amy/Ben and original text absent/Amy give 12 states. Three snapshots give 36 delete cases. `seedTicketAnswers` reads both scopes with `sealedLineAnswersPart` and `openBookedLineAnswers`. It runs `countHiddenLineAnswers` and `deleteHiddenLineAnswers`. The tests check the count, both scopes, exact text, string IDs and delete counts. They try stale snapshots first, then a match and a repeat. Ticket zero must survive. A fault on the second delete must restore the original.
- **Preserved actions and controls.** `test/blackbox/bookings/attendee-warnings.test.ts` lowers then raises quantity before confirmation (`bookedDeleteData`). Another admin restores the ticket, edits the answer and hides it again (`staleSnapshotDeleteData`). `test/blackbox/answers/cleared-hidden.test.ts` clears the answer before the quantity falls (`missedHiddenWarningData`). `specs/attendees/warnings-about-a-booking.feature` checks restoration before and after deletion.
- **Redundant.** `ObserveWarning` and `ConfirmDelete` chose from the same finite states and permitted any snapshot. The quantity and edit actions assumed their effects. The SQL checks cover that whole product, not arbitrary transaction schedules. A snapshot identifies the current text, not the history of edits.

### ModalFocus

- **Strengthened.** `test/ui/client/admin/modal-lifecycle.test.ts` starts at `EMPTY_SCREEN`. The old 31 screens covered every ordered subset of `a`, `b`, `c` and both focus holders on nonempty stacks. All ten inputs remain: open, raise and close for each key, plus a page press. `expectedScreen` checks the complete `transitionScreen` result. A live open or raise takes the top and focus. A page press moves nothing. The last close returns focus to the page. Other events retain focus.
- **Preserved controls.** The exact `dimmingFor` set leaves only the page or top window bright (`twoBrightFocusData`). A page press must transfer focus even with one window (`stuckFocusData`). `test/ui/client/admin/modal-focus.test.ts` also checks unchanged object identity. These checks concern the reducer, not browser focus delivery.

### ModalLifecycle

- **Strengthened.** `test/ui/client/admin/modal-lifecycle.test.ts` combines the former 71 stacks and 12 inputs with focus, raises for `b` and `c`, and a second restore size. The test tries all 16 inputs at each of 141 reachable screens, even for absent keys and duplicate events. It checks each result before it merges equal screens. This covers all finite orders for the selected deterministic reducer inputs.
- **Preserved.** Windows measure 2 by 2. Only `a` moves. It opens at 0 or 2 on both axes. A drag to 3 stops at 2. Resize clamps to 0. Restore uses the saved point or clamps it to 0. `position` checks the first minimise, repeated minimise, drag and resize before restore. `expectedScreen` checks close then reopen and the order of every survivor. `test/ui/client/admin/modal-state.test.ts` also checks separate axes and oversized windows.
- **Preserved controls.** Minimise at 2 must save 2 (`forgottenPositionModalData`). Close of `a` in `a,b,c` must leave `b,c` (`reversedSurvivorsModalData`). **Redundant:** two keys cannot occupy one array index (`duplicateRankModalData`). Exact arrays expose duplicate or lost keys. Neither modal test needs the former matrix IDs or joins. Both assume finite measurements and synchronous calls, not browser event order or eventual progress.

## Warehouse stock

The stock tests use isolated databases and serial commands, except for the pure review test.
The former models allowed any order of observations that matched their state fields.
They did not execute new commands at those joins.
Each law checked one observation and its source or result, not the whole path to it.
The tests check each observation directly. They do not prove induction over new histories, locks or eventual progress.

`test/shared/db/stock/command-helpers.ts` and `test/test-utils/observed-steps.ts` supply two checks:

- `expectCommand` replaces `StockCommandRules`. Independent move tables specify the legal sources and target of each event.
  An absent row takes precedence over a stale page. A stale page takes precedence over an illegal move.
  Only retired rows can go. Saves, moves and events advance the revision once. Deletion leaves revision zero.
  A refusal must keep the whole observed record. Each test also checks the set of cases with multiplicity.
- `expectStepChanges` checks a fixed start, each verdict and each subsequent snapshot against explicit changes.
  A refusal permits no change. An earlier failure cannot disappear after a later success.
  This replaces the failure flags and idle steps, not the production transactions.

### StockItemCommands

`test/shared/db/stock/item-commands.test.ts` checks 193 cases from `observeItemCommands`.
A new item starts available without a link. Seven physical statuses exclude the separate availability label `reserved`.
Each status faces nine events, save and move on current and old pages, plus delete and attach.
Four statuses also face retirement, attach and detach with a link. A deleted item faces all commands except detach.
`transitionStockItem` and `stockItemWrites.update` must follow 21 legal moves and the independent location rules.
Only available, damaged and maintenance items can move to the second open site. The sample has no holds.

- Preserved: `staleCheckInData` keeps a missing item after another save. `checkedInRetiredData` refuses check-in after retirement.
- Preserved: `checkedOutMoveData` forbids a location change. `retireLinkedData` protects the kit link. Attach and detach leave the revision and history intact.
- Strengthened: `moveWithoutHistoryData` and `locationMoveWithoutHistoryData` check the entire movement sequence, with both statuses and places.
  `test/blackbox/stock/item-status.test.ts` and `test/blackbox/stock/item-moves.test.ts` force each history write to fail and check rollback.
- Preserved: `deletedInUseData` and `failedSecondDeleteData` check `deleteStockItem` before retirement and after deletion. A successful delete clears history.

### StockLocationCommands

`test/shared/db/stock/location-commands.test.ts` checks 157 cases from `observeLocationCommands`.
A new location starts active and empty. Five statuses cover five events, 13 legal moves, save and delete.
The matrix includes old pages, a deleted location and one child in each non-retired status.
`stockLocationWrites` can add or move a child into a live parent. Child removal and stock changes keep the parent revision.
`transitionStockLocation` must leave retired and absent locations empty. The stock sample uses zero to two items, not whole trees.

- Preserved: `staleReopenData` and `reopenedRetiredData` protect quarantine and retirement.
  `test/blackbox/stock/location-status.test.ts` sends an old request after quarantine replaces Full.
- Preserved: `deletedInUseData` and `failedSecondDeleteData` check `deleteStockLocation` before retirement and after deletion.
- Strengthened: `retiredWithChildData` and `childOfRetiredData` check exact child counts on both sides, not just presence.
- Strengthened: `retiredWithStockData` and `stockOfRetiredData` check retirement and putaway. Only active locations take new stock.
  `test/blackbox/stock/items-api.test.ts` deletes one of two items, tries retirement, moves the survivor, retires the same bin and retries putaway.

### StockKitLinks

`test/shared/db/stock/kit-links.test.ts` checks `observeKitLinks` with bulk A and B, unit C and six initially empty directed pairs.
Both link tests replace `StockLinkRules` with exact endpoint states and revisions after each command.
They cover bulk, unit, retired and absent items. Only the target can change. A multi-unit requirement prevents a switch to unit.
Each link has one or two units. The fixtures assume current revisions and no bookings.

- Preserved: `cycleLink` checks `attachStockItemAccessory` on self, reverse and transitive cycles. A former control inserted a cycle outside the guard.
- Strengthened: `doublePacked` checks both parent orders on attach and update. A loose link can coexist with one packed parent.
- Strengthened: `wrongEdge` changes each parent's quantity through `updateStockItemAccessory`. Each snapshot checks all pairs, row count, quantity and both flags separately.
  Unit quantity takes precedence over a second packed parent. `kitLinkOps.detach` must affect only its pair.
- Preserved: `retiredLinked` blocks retirement at either end. After detach, retirement can precede deletion. Duplicate, retired and absent endpoints give distinct refusals.
- Redundant: `invalidBefore` inserted a two-cycle into the first fact. The test requires an empty graph and checks every subsequent graph.

### StockListingLinks

`test/shared/db/stock/listing-links.test.ts` checks `observeLinks` with bulk A, unit B, two listings X and Y and four initially empty pairs.
`itemListingLinks` must detect a duplicate before a unit quantity error. Update and detach require the exact pair.
`performListingDelete` needs a live listing and no links to it. A link to the other listing does not block deletion.

- Strengthened: `wrongPair` and `detachBoth` check changes to X and Y and both detach orders. Each result includes every quantity, endpoint, item revision and link count.
- Strengthened: `retiredLinked` blocks retirement until the last link goes. A mode change cannot revive a retired item.
  The test distinguishes absent endpoints from retired ones. `test/blackbox/stock/listing-races.test.ts` also races attach against retirement and deletion.
- Redundant: `invalidBefore` put three units in an empty pair. The test checks the empty start. Three exceeded the sample, not the production limit.

### StockAllocations

`test/shared/db/stock/allocation-evidence.test.ts` checks reservation forms and stored rows for two one-ticket bookings and one available undated unit.
The first trace spans item revisions 1 to 5. Each reserve or cancellation adds one revision. Each completed pair leaves one cancelled row.
The other trace lets the second booking win. The model joined only owner and revision, not ticket counts or row identities.

- Strengthened: `wrongOwner` and `double` check both winners and a customer mismatch. `lost` checks the original item revision, quantity, owner and status of each historic claim.
- Strengthened: `remove` checks the actual `trg_listing_attendees_stock_update` refusal and both ticket counts. The other booking can lose its last ticket.
- Preserved: `steal` blocks `transitionStockItem` at checkout. `debit` keeps physical quantity and status. `stale` retries the first form after cancellation.
- Redundant: `invalidBefore` injected two active claims at the start. The first read requires no rows and each later read checks all claims.

### StockKitReservations

`test/shared/db/stock/kit-reservation-evidence.test.ts` checks reservations, holds and transfers through forms, API calls and stored rows.
Two undated bookings share three lamps and four leads. Each kit needs two leads per lamp. Neither item has a listing link.
The sample has one required part, one live hold and requests or cancellations of one, two or four units.
The former join used live quantities alone. The tests also check history and the destination of a transfer.

- Preserved: `omit`, `ignoreShortage` and `unscaled` distinguish a lamp alone from a kit. Three leads cannot serve two kits. Four suffice.
- Strengthened: `partial`, `overflow` and `debit` check every row, both item revisions and unchanged stock on each refusal. Success adds one row per batch.
- Strengthened: `lost` cancels lamps and leads separately. Each cancellation keeps its row and the other booking's lamp.
- Strengthened: `droppedHold` and `doubleClaim` check a shortage, a quantity mismatch and a successful transfer after release.
  `failTransferWrite` aborts the final hold update after both inserts. The test checks rollback, retry, cancellation and refusal of a second transfer.
- Redundant: `invalidBefore` invented a negative lead count. The test checks zero initial claims and exact quantities after each command.

### StockSupplyConservation

`test/blackbox/stock/supply-evidence.test.ts` checks hold creation, release, expiry and free stock through the API.
Capacities are 0, 1, 2, 5 and 1,000,000. Ada and Ben compete before and after release. Cara can claim after expiry.
The shared batch holds two units for Ada and one for Ben. The clock advances one day per step.
The former join ignored dates, keys and revisions. The test also checks replay and conflicting requests.

- Strengthened: `duplicate`, `partial` and `removed` check each live quantity and the exact free count. The available item retains its quantity and revision one.
- Strengthened: `missedRelease` compares stale and current requests. Each recipient can leave first. A hold of 999,999 leaves exactly one unit free.
- Preserved: `earlyExpiry` and `lateExpiry` check the last day and the next day against both the verdict and live rows.
- Redundant: `invalidBefore` invented a negative total. Each trace starts empty. `test/blackbox/stock/hold-storage.test.ts` also checks the database constraint on zero quantity.

### StockCatalogueImpact

`test/shared/stock/catalogue-impact.test.ts` calls `reviewImpact` for kit 1 and lamp 2.
The twelve original cases assume complete input rows in stable order. The sample changes three lamps to six across two bookings.
`changedAssignment` requires a new review when only the assigned quantity changes.
The last sample name did not affect the next decision. `test/blackbox/stock/impact-api.test.ts` separately checks real edits after a new booking and concurrent changes.

- Preserved: `unreviewedData` and `refusedReviewData` distinguish absent, unrelated and exact codes. Empty impact needs no review, even after a previous preview.
- Strengthened: `otherBookingData` and `otherKitData` vary customer, line, edit endpoints, table and quantity independently.
- Strengthened: `oldPreviewData` redistributes equal totals and varies prior needs, row order and multiplicity. `expectPreview` checks current rows, message, code format and exact retry.

### StockRecordExtras

`test/shared/db/stock/extras.test.ts` checks the links for one item and one location.
Each observation spans a current save, stale clear, retirement, image and note writes, deletion and late writes.
The model retained only the verdict flag between observations. It did not interleave transactions.

- Preserved: `staleChoiceData` checks `revisionWrites` and the exact option that survives the old form.
- Strengthened: `leftoverImageData` checks the image, note and option IDs before deletion. `clearStockRecordLinks` must leave no links immediately afterwards.
- Strengthened: `lateNoteData` checks that `createOwnerNote` returns null and `chooseItemImages` returns `notFound`. A second read must still show no links.
