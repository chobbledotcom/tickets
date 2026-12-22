---------------------------- MODULE InvoiceFlow ----------------------------
EXTENDS Apalache, Integers, ModelRules, InvoiceFlowData

\* An attendee is a customer who books places. An invoice is a bill for that
\* customer. An operator previews a draft before the site stores the bill.
\* If the draft asks for two pence and a payment leaves only one penny due,
\* the site must refuse the draft. A different bill must not take a number
\* that the site already used. At most one bill can be open at a time.
\*
\* EXTENDS imports integer rules, the shared verdict helper in ModelRules
\* and the generated InvoiceFlowData. == defines a rule, not an assignment.
\* A prime marks the value after a step. The checker explores possible steps,
\* not a programme that performs the actions in a fixed order.
\*
\* scripts/verify-models/invoice-flow.ts supplies Attempts. Each fact records
\* one statement from src/shared/db/invoices.ts on an isolated production
\* schema. createInvoiceStatement returns a row for success and none for a
\* refusal. cancelInvoiceStatement and markOpenInvoicesPaidStatement report
\* the number of rows that changed. The producer reads both stored statuses
\* before and after the write. A database error stops the producer.
\*
\* A ledger records money that the attendee owes or pays. expectedAmount is
\* the draft or settlement amount in minor currency units. Cancel ignores it.
\* liveAmount is the stored sale of three units less the stored payment of
\* one, two or three units. This calculation does not use the account query
\* that the production statements use. Amounts belong to individual examples,
\* not to a history of payments between steps. A settlement here tests only
\* the statement that closes invoices, not the payment that follows it.
\*
\* The examples assume one ordinary attendee with unchanged contact details.
\* Numbers 1 and 2 distinguish an occupied number from a free one. The facts
\* cover each pair of statuses with at most one open bill. They do not prove
\* all amounts, concurrent schedules, deletion, contact edits or SQL rollback.
\* Separate route and database tests must check those boundaries.

VARIABLES
  \* The stored status at number 1. New means open. Cancelled and paid mean
  \* closed. Absent means that this number has no row.
  \* @type: Str;
  firstInvoice,
  \* The stored status at number 2 for the same attendee.
  \* @type: Str;
  secondInvoice,
  \* Model evidence only. FALSE remembers one failed check so that a later
  \* good action cannot hide the failure.
  \* @type: Bool;
  allAttemptsSafe

\* \in means membership. Only the three stored statuses and absent are valid.
TypeOK ==
  /\ firstInvoice \in InvoiceStatuses
  /\ secondInvoice \in InvoiceStatuses
  /\ allAttemptsSafe \in BOOLEAN

\* Only a new invoice can close or prevent a second open invoice.
\* @type: (Str) => Bool;
IsOpen(status) == status = "new"

\* The number that the fact names.
\* @type: (Int) => Str;
StatusAt(slot) == IF slot = 1 THEN firstInvoice ELSE secondInvoice

\* The second status distinguishes the initial state from a closed bill.
\* @type: (Int) => Str;
StatusElsewhere(slot) == IF slot = 1 THEN secondInvoice ELSE firstInvoice

\* Two open bills can ask the same customer for the same money twice.
OpenCount ==
  (IF IsOpen(firstInvoice) THEN 1 ELSE 0) +
  (IF IsOpen(secondInvoice) THEN 1 ELSE 0)

\* A draft must still match a positive balance. Even a paid or cancelled
\* invoice keeps its number. An open invoice blocks every other number.
\* /\ requires all conditions. ~ means not.
\* @type: ($attemptsFact) => Bool;
CanCreate(attempt) ==
  /\ attempt.statusBefore = "absent"
  /\ ~IsOpen(attempt.otherBefore)
  /\ attempt.liveAmount > 0
  /\ attempt.expectedAmount = attempt.liveAmount

\* Only an open invoice can close. Settlement also needs the exact balance.
\* \/ permits any of the alternatives. No result from SQL sets this verdict.
\* @type: ($attemptsFact) => Bool;
ShouldAccept(attempt) ==
  \/ /\ attempt.kind = "create"
     /\ CanCreate(attempt)
  \/ /\ attempt.kind = "cancel"
     /\ IsOpen(attempt.statusBefore)
  \/ /\ attempt.kind = "settle"
     /\ IsOpen(attempt.statusBefore)
     /\ attempt.expectedAmount = attempt.liveAmount

\* Compare the actual response and the two stored results with the law.
\* A refusal keeps both statuses. A success changes only its own number.
\* @type: ($attemptsFact) => Bool;
SafeAttempt(attempt) ==
  /\ attempt.accepted = ShouldAccept(attempt)
  /\ attempt.otherAfter = attempt.otherBefore
  /\ attempt.statusAfter =
       (IF ~attempt.accepted THEN attempt.statusBefore
        ELSE IF attempt.kind = "create" THEN "new"
        ELSE IF attempt.kind = "cancel" THEN "cancelled" ELSE "paid")

\* Check Init first. Next, check one step from every state that satisfies
\* Safety. Together these checks cover every finite sequence of the selected
\* examples. The retained evidence concerns applied facts, not future work.
Safety ==
  /\ TypeOK
  /\ OpenCount <= 1
  /\ allAttemptsSafe

\* The first draft meets two free numbers. The producer runs this case on
\* an empty invoice table, not on a table with one closed bill.
Init ==
  /\ firstInvoice := "absent"
  /\ secondInvoice := "absent"
  /\ allAttemptsSafe := TRUE

\* \E permits any fact that matches both current statuses, not only the first.
\* Use both observed results even on refusal. ChecksStillPass retains failure.
AttemptStep ==
  \E attempt \in Attempts :
    /\ StatusAt(attempt.slot) = attempt.statusBefore
    /\ StatusElsewhere(attempt.slot) = attempt.otherBefore
    /\ firstInvoice' :=
         IF attempt.slot = 1 THEN attempt.statusAfter ELSE attempt.otherAfter
    /\ secondInvoice' :=
         IF attempt.slot = 2 THEN attempt.statusAfter ELSE attempt.otherAfter
    /\ allAttemptsSafe' := ChecksStillPass(allAttemptsSafe, SafeAttempt(attempt))

\* One step applies a fact or pauses without a change. Safety does not
\* require an invoice to close or a payment to arrive.
Next ==
  AttemptStep \/
  UNCHANGED <<firstInvoice, secondInvoice, allAttemptsSafe>>

=============================================================================
