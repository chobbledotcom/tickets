------------------------ MODULE HiddenAnswers ------------------------
EXTENDS Apalache, ModelRules, HiddenAnswersData

\* This module names one mathematical model. EXTENDS imports shared rules and
\* generated facts. A name followed by == defines a rule. It does not assign
\* a value as an application statement does.
\*
\* A booking line holds a booked quantity of tickets for one listing. A
\* per-ticket question asks one free-text answer for each ticket of that line.
\* Ticket numbers start at zero. This model tracks ticket one (the second
\* ticket) while ticket zero stays booked.
\*
\* Lowering a line's quantity from two to one leaves ticket one unbooked, but
\* keeps its stored answer in attendee_answers and its original answer in
\* answers_at_booking. Staff can raise the quantity back to two to restore
\* that answer, or open the delete confirmation page to delete it.
\*
\* The bad outcomes:
\* - a confirmed delete removes a ticket answer that is booked again (qty = 2);
\* - a confirmed delete with a stale snapshot removes an answer whose text
\*   changed after the confirmation page opened;
\* - a confirmed delete leaves a hidden original or current row behind when
\*   the ticket stayed hidden and unchanged;
\* - the warning count or detail scope disagrees with whether a hidden answer
\*   exists (for example, missing an answer that staff cleared before lowering
\*   the quantity).
\*
\* scripts/verify-models/hidden-answers.ts builds HiddenAnswersData. It runs
\* the real production SQL in countHiddenLineAnswers and
\* deleteHiddenLineAnswers (src/shared/db/questions/attendee-answers/hidden.ts)
\* and sealedLineAnswersPart (src/shared/db/questions/attendee-answers/at-booking.ts)
\* against an isolated production-schema SQLite database.
\*
\* WarningFacts holds the observed warning count and booked/hidden readback
\* for each reachable state of ticket one. DeleteFacts holds the observed
\* result of deleteHiddenLineAnswers for every reachable state and every
\* confirmation snapshot (none, v1, v2).
\*
\* The domain covers one attendee, one listing, one per-ticket question,
\* quantities one and two, current answers none/v1/v2, and original answers
\* none/v1. Multiple lines, concurrent SQL transactions, authentication, and
\* eventual deletion remain outside this model. Black-box tests in
\* test/blackbox/bookings/attendee-warnings.test.ts and
\* test/blackbox/answers/cleared-hidden.test.ts cover stale forms and cleared answers.

VARIABLES
  \* Booked quantity of the line: 1 hides ticket one, 2 books ticket one.
  \* @type: Int;
  qty,
  \* Current answer in attendee_answers for ticket one: none, v1, or v2.
  \* @type: Str;
  current,
  \* Original answer in answers_at_booking for ticket one: none or v1.
  \* @type: Str;
  original,
  \* Model-only flag that stays FALSE if any warning observation disagrees
  \* with the independent visibility law.
  \* @type: Bool;
  warningSafe,
  \* Model-only flag that stays FALSE if any confirmed delete removes a
  \* booked or changed answer, or fails to clear a matched hidden answer.
  \* @type: Bool;
  deleteSafe

TypeOK ==
  /\ qty \in 1..2
  /\ current \in AnswerTexts
  /\ original \in OriginalTexts
  /\ warningSafe \in BOOLEAN
  /\ deleteSafe \in BOOLEAN

\* Ticket one holds stored text when either attendee_answers or
\* answers_at_booking holds a value for it.
\* @type: (Str, Str) => Bool;
HasText(curr, orig) == curr # "none" \/ orig # "none"

\* Independent visibility law: ticket one is hidden iff the line books fewer
\* than two tickets and at least one table holds text for ticket one.
\* @type: (Int, Str, Str) => Bool;
IsHidden(q, curr, orig) == q = 1 /\ HasText(curr, orig)

\* Independent check on one warning observation: countHiddenLineAnswers and
\* the "hidden" scope of sealedLineAnswersPart must report ticket one iff
\* IsHidden holds. Overview must show it as booked in the "all" scope iff
\* q = 2 and HasText.
\* @type: ($warningFactsFact) => Bool;
WarningAgrees(fact) ==
  /\ (fact.hiddenCount = 1) <=> IsHidden(fact.qty, fact.current, fact.original)
  /\ (fact.hiddenCount = 0) <=> ~IsHidden(fact.qty, fact.current, fact.original)
  /\ fact.inHidden <=> IsHidden(fact.qty, fact.current, fact.original)
  /\ fact.inBooked <=> (fact.qty = 2 /\ HasText(fact.current, fact.original))

\* Independent check on one confirmed delete: the batch deletes rows iff
\* ticket one is hidden (qty = 1) and the current text still matches the
\* snapshot that the confirmation page captured. A refused delete changes
\* neither table. A matched delete clears both tables when text existed.
\* @type: ($deleteFactsFact) => Bool;
DeleteAgrees(fact) ==
  LET shouldDelete == fact.qty = 1 /\ fact.current = fact.snapshot
  IN /\ shouldDelete =>
          /\ fact.currentAfter = "none"
          /\ fact.originalAfter = "none"
          /\ (fact.deletedRows > 0) <=> HasText(fact.current, fact.original)
     /\ (~shouldDelete) =>
          /\ fact.deletedRows = 0
          /\ fact.currentAfter = fact.current
          /\ fact.originalAfter = fact.original

\* All six reachable warning observations and eighteen delete observations
\* must exist so an empty fact set cannot pass Safety trivially.
Coverage ==
  /\ \A q \in 1..2 :
       \A c \in AnswerTexts :
         \A o \in OriginalTexts :
           \E w \in WarningFacts : w.qty = q /\ w.current = c /\ w.original = o
  /\ \A q \in 1..2 :
       \A c \in AnswerTexts :
         \A o \in OriginalTexts :
           \A s \in AnswerTexts :
             \E d \in DeleteFacts :
               d.qty = q /\ d.current = c /\ d.original = o /\ d.snapshot = s

\* Safety combines type membership, fact coverage, and permanent verdicts.
Safety ==
  /\ TypeOK
  /\ Coverage
  /\ warningSafe
  /\ deleteSafe

\* Start after a two-ticket booking where ticket one holds v1 in both tables.
Init ==
  /\ qty := 2
  /\ current := "v1"
  /\ original := "v1"
  /\ warningSafe := TRUE
  /\ deleteSafe := TRUE

\* Whether a generated fact's state triple matches the current state.
\* @type: (Int, Str, Str) => Bool;
MatchesState(q, c, o) ==
  /\ q = qty
  /\ c = current
  /\ o = original

\* Observe the warning count and booked/hidden readback at the current state.
\* \E permits any matching fact. ChecksStillPass keeps any earlier failure.
ObserveWarning ==
  \E fact \in WarningFacts :
    /\ MatchesState(fact.qty, fact.current, fact.original)
    /\ warningSafe' := ChecksStillPass(warningSafe, WarningAgrees(fact))
    /\ UNCHANGED <<qty, current, original, deleteSafe>>

\* Run a confirmed delete with any snapshot captured earlier. A prime marks
\* the state after the step.
ConfirmDelete ==
  \E fact \in DeleteFacts :
    /\ MatchesState(fact.qty, fact.current, fact.original)
    /\ current' := fact.currentAfter
    /\ original' := fact.originalAfter
    /\ deleteSafe' := ChecksStillPass(deleteSafe, DeleteAgrees(fact))
    /\ UNCHANGED <<qty, warningSafe>>
LowerQuantity ==
  /\ qty = 2
  /\ qty' := 1
  /\ UNCHANGED <<current, original, warningSafe, deleteSafe>>

\* Staff raise the line's quantity from one to two. Stored answers return.
RaiseQuantity ==
  /\ qty = 1
  /\ qty' := 2
  /\ UNCHANGED <<current, original, warningSafe, deleteSafe>>

\* While ticket one is booked, staff edit or clear its current answer. The
\* original stays untouched.
EditBookedAnswer ==
  /\ qty = 2
  /\ \E nextText \in AnswerTexts :
       /\ nextText # current
       /\ current' := nextText
  /\ UNCHANGED <<qty, original, warningSafe, deleteSafe>>

\* Next allows any observation, confirmed delete, quantity change, booked
\* answer edit, or stutter pause. No rule forces an action to occur.
Next ==
  \/ ObserveWarning
  \/ ConfirmDelete
  \/ LowerQuantity
  \/ RaiseQuantity
  \/ EditBookedAnswer
  \/ UNCHANGED <<qty, current, original, warningSafe, deleteSafe>>

=============================================================================
