---------------------------- MODULE ModelRules ----------------------------
EXTENDS Apalache, Integers, FiniteSets, Sequences
\* A model describes possible application states and the events between them.
\* A state is the set of current variable values, not necessarily a stored row.
\* A rule states a condition that those values or an event must satisfy.
\* This module holds shared rules, not an independent application lifecycle.
\* Callers import these definitions with EXTENDS ModelRules.
\* Name == expression defines a rule. In an action, := assigns a next value.
\* Type comments tell Apalache the expected input and result types.
\* Bool is TRUE or FALSE. Str is text. Set(Str) is a set of text values.
\*
\* A producer turns selected production outcomes into example records, or facts.
\* A verdict is TRUE when a fact passes a rule, and FALSE when it fails.
\* This helper has no generated facts, Init, Next, or separate safety claim.
\* Each caller supplies its event meanings, facts, and required Safety condition.

\* A refused attempt must leave the declared state unchanged.
\* sourceState is the label before the attempt. targetState is the label after it.
\* accepted distinguishes a permitted event from a refused one.
\* An accepted attempt passes this rule without a target-state check.
\* The caller must check accepted moves against its own business rules.

\* @type: ({ accepted: Bool, sourceState: Str, targetState: Str, a }) => Bool;
RefusedActionKeepsState(attempt) ==
  IF attempt.accepted
  THEN TRUE
  ELSE attempt.sourceState = attempt.targetState

\* A production sample must match the declared state, which must be allowed.
\* For example, a refund result must match a state that its machine declares.
\* \in means membership. An unknown declared state returns FALSE.
\* @type: (Str, Str, Set(Str)) => Bool;
SampleMatchesDeclaredState(declaredState, storedState, allowedStates) ==
  IF declaredState \in allowedStates
  THEN storedState = declaredState
  ELSE FALSE

\* Remember every failed check. A later success must not erase an earlier fault.
\* For example, checks TRUE, FALSE, TRUE must leave the remembered result FALSE.
\* This Boolean is model evidence, not an application status or database field.
\* @type: (Bool, Bool) => Bool;
ChecksStillPass(previousChecksPassed, currentCheckPassed) ==
  IF previousChecksPassed
  THEN currentCheckPassed
  ELSE FALSE

\* Check one observed command step against the expected verdict and post-state.
\* @type: (Bool, Str, Str, s, s) => Bool;
ObservedStepMatches(previousSafe, observedOutcome, expectedVerdict, observedAfter, expectedAfter) ==
  ChecksStillPass(
    previousSafe,
    observedOutcome = expectedVerdict /\ observedAfter = expectedAfter
  )

\* Record one attempted move and retain its safety verdict.
\* An edge is one attempted change from a source state to a target state.
\* targetState is its observed result label, even if that result breaks a rule.
\* safe is the caller's remembered result. verdict is this attempt's result.
\* A prime names the value after the step. := marks each assignment.
\* Callers pass state variables for state and safe. After substitution, a prime
\* applies to those variables, not to a temporary value.
\* Example: a refund step reaches its declared target but breaks an identity rule.
\* Its FALSE verdict remains visible even after a later valid step.
\* This rule does not refuse an unsafe move. The caller's Safety must reject it.
\* @type: (Str, Str, Bool, Bool) => Bool;
AttemptedEdge(state, targetState, verdict, safe) ==
  /\ state' := targetState
  /\ safe' := ChecksStillPass(safe, verdict)

\* A table of observed states is a tuple of records, one for each state. A row id
\* starts at zero, so row id 0 is tuple position 1. A caller supplies its own
\* table, its own matrix of targets, and its own laws over the rows.

\* The ids of the rows of a table.
\* @type: (Seq(a)) => Set(Int);
RowIds(rows) == {index - 1 : index \in DOMAIN rows}

\* The row with this id.
\* @type: (Seq(a), Int) => a;
RowAt(rows, id) == rows[id + 1]

\* A table and its matrix of targets must agree. Each row stores its own id.
\* Each state has one target for each event. Each target is the id of a state.
\* @type: (Seq({ id: Int, a }), Seq(Seq(Int)), Set({ event: Int, b })) => Bool;
TablesWellFormed(rows, targets, events) ==
  LET eventIds == {e.event : e \in events}
  IN /\ Len(rows) > 0 /\ events # {} /\ Len(targets) = Len(rows)
     /\ Cardinality(eventIds) = Cardinality(events)
     /\ eventIds = RowIds(targets[1])
     /\ \A index \in DOMAIN rows : rows[index].id = index - 1
     /\ \A source \in RowIds(rows) :
          /\ Len(targets[source + 1]) = Cardinality(events)
          /\ \A event \in eventIds :
               targets[source + 1][event + 1] \in RowIds(rows)

\* A stack of three windows a, b, and c stores one rank for each window. Rank 0
\* means that the window is absent. Ranks run from the bottom, at 1, to the top.

\* The rank of one window.
\* @type: ({ aRank: Int, bRank: Int, cRank: Int, r }, Str) => Int;
RankOf(s, key) ==
  IF key = "a" THEN s.aRank ELSE IF key = "b" THEN s.bRank ELSE s.cRank

\* The number of open windows.
\* @type: ({ aRank: Int, bRank: Int, cRank: Int, r }) => Int;
OpenWindows(s) == (IF s.aRank > 0 THEN 1 ELSE 0) +
                  (IF s.bRank > 0 THEN 1 ELSE 0) + (IF s.cRank > 0 THEN 1 ELSE 0)

\* Each rank is 0 to 3, and no rank is above the number of open windows.
\* @type: ({ aRank: Int, bRank: Int, cRank: Int, r }) => Bool;
RanksInRange(s) ==
  \A key \in {"a", "b", "c"} :
    /\ RankOf(s, key) \in {0, 1, 2, 3}
    /\ RankOf(s, key) <= OpenWindows(s)

=============================================================================
