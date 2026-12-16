----------------------- MODULE ServiceCostLifecycle -----------------------
EXTENDS Apalache, Integers, ModelRules, ServiceCostLifecycleData

\* A service event is work such as a repair. Its cost can belong to one
\* listing (an item for hire) or to the business. The ledger records each
\* change as one transfer, or leg, between that account and the outside world.
\* For example, a repair costs 25 pence in August. A later correction adds
\* 15 pence. A reversal must remove all 40 pence from August, not from the
\* month of the reversal. No form can put money back on the reversed cost.
\*
\* scripts/verify-models/service-cost.ts supplies the facts. CostStarts pairs
\* planServiceCost results with separate account, date and amount examples.
\* Listing 3 uses cost:3. Event 9 uses business_cost:9 for Other business cost.
\* Original transfer ids 7 and 17 distinguish these costs on the same event.
\* Their different dates expose a substitution of one date for the other.
\* CostChanges calls planServiceCostAdjustment for fresh and old forms. It
\* supplies the next transfer id for a post and calls serviceCostBalance on
\* the example history with that signed leg. The newest transfer id is the
\* revision. Zero for seen means that the form supplied no revision.
\* CostReplays calls matchesStoredCostReplay on a reference hit. For a match,
\* serviceCostReplayReceipt reads the balance of the original transfer group.
\* These are decision and receipt facts, not observations of database writes.
\*
\* The histories include 25, 40, 25 again and reversal after each amount.
\* Other targets include one and the largest safe integer. The model assumes
\* valid whole amounts, an ordered history and one fresh id per new transfer.
\* It does not claim coverage of all prices, sequences of edits or currencies.
\* Tests must check reference lookup, encryption, row order, transaction
\* isolation, concurrent writes and Money reports against the real database.
\* A match or a refusal does not call the writer in this model. Database tests
\* must check that boundary too. Safety does not guarantee eventual progress.
\*
\* EXTENDS imports the generated facts, integer rules, Apalache assignments
\* and the shared check memory. == defines a rule. This model describes
\* possible states and steps, not a program that runs from top to bottom.
VARIABLES
  \* Original transfer id. A change never selects a different cost.
  \* @type: Int;
  costId,
  \* Cost in minor units, as the balance rule reports it.
  \* @type: Int;
  amount,
  \* The latest transfer id, not the amount that the operator last saw.
  \* @type: Int;
  revision,
  \* Independent sum of signed transfers in minor units. Model evidence only.
  \* @type: Int;
  ledger,
  \* Model evidence that retains a failure even if a later step passes.
  \* @type: Bool;
  safe

\* A transfer out of the cost account adds to the cost. A transfer back
\* reduces it. Use the actual direction and units, not the requested change.
\* @type: ({ source: Str, units: Int, a }) => Int;
Signed(leg) == IF leg.source = "external:world" THEN 0 - leg.units ELSE leg.units

\* Init starts immediately after the first transfer. The choice permits any
\* original, not only the first row. A wrong date or account must remain a
\* possible start so the initial check detects it. := gives each initial value.
\* @type: Bool;
Init ==
  \E c \in CostStarts :
    /\ costId := c.costId
    /\ amount := c.requested
    /\ revision := c.costId
    /\ ledger := Signed(c)
    /\ safe := (c.requested > 0 /\ c.occurredAt = c.date /\
                 c.source = c.account /\ c.destination = "external:world")

\* A repeat of the current amount succeeds even on an old form. Otherwise
\* zero closes the cost. A return from 40 to 25 does not renew a form for
\* the first 25: the form must carry the newest id, not a familiar amount.
\* @type: ($costChangesFact) => Str;
RequiredDecision(f) ==
  IF f.target = f.before THEN "saved"
  ELSE IF f.before = 0 THEN "reversed"
  ELSE IF f.seen # f.revision THEN "stale"
  ELSE "post"

\* Both ends must agree with the direction of the correction. The internal
\* note must link the transfer to this original, even after a change of holds.
\* @type: ($costStartsFact, $costChangesFact) => Bool;
CorrectTransfer(c, f) ==
  /\ f.units > 0 /\ f.linked /\ f.occurredAt = c.date
  /\ IF f.target > f.before
     THEN f.source = c.account /\ f.destination = "external:world"
     ELSE f.source = "external:world" /\ f.destination = c.account

\* A post must reach the target and advance the revision. A refusal or a
\* repeat has no leg (zero units) and must preserve both stored values.
\* @type: ($costStartsFact, $costChangesFact) => Bool;
SafeChange(c, f) ==
  /\ f.kind = RequiredDecision(f)
  /\ IF f.kind = "post"
     THEN /\ CorrectTransfer(c, f)
          /\ f.after = f.target /\ f.afterRevision > f.revision
     ELSE /\ f.units = 0 /\ f.after = f.before /\ f.afterRevision = f.revision

\* A replay uses the original amount, event, destination and note. A new
\* event date alone is not a new cost. A missing event or any other change
\* must refuse. A valid receipt shows today's balance and the original date.
\* @type: ($costStartsFact, $costReplaysFact) => Bool;
SafeReplay(c, f) ==
  IF f.probe \in {"same", "rescheduled"}
  THEN /\ f.kind = "replayed" /\ f.replyId = c.costId
       /\ f.replyAmount = amount /\ f.replyDate = c.date
  ELSE f.kind = "mismatch"

\* The inductive check can choose any integer values, not just those from
\* the example histories. The safety laws below constrain that choice.
\* @type: Bool;
TypeOK ==
  /\ costId \in Int
  /\ amount \in Int
  /\ revision \in Int
  /\ ledger \in Int
  /\ safe \in BOOLEAN

\* The initial check tests Safety for each start. The step check starts at
\* any state that satisfies Safety and asks if one Next step preserves it.
\* The independent sum must always equal the non-negative reported amount.
\* @type: Bool;
Safety ==
  /\ TypeOK
  /\ safe /\ amount >= 0 /\ ledger = amount
  /\ revision >= costId
  /\ \E c \in CostStarts : c.costId = costId

\* @type: ({ costId: Int, before: Int, revision: Int, a }) => Bool;
MatchesCost(f) ==
  /\ f.costId = costId /\ f.before = amount /\ f.revision = revision

\* Any fact with this cost, amount and revision can occur. A prime names the
\* next value. Apply even an unsafe result so that Safety can detect it.
\* ChecksStillPass retains an earlier failure as well as a new failure.
\* @type: ($costStartsFact) => Bool;
Change(c) ==
  \E f \in CostChanges :
    /\ MatchesCost(f)
    /\ amount' := f.after /\ revision' := f.afterRevision
    /\ ledger' := ledger + Signed(f)
    /\ safe' := ChecksStillPass(safe, SafeChange(c, f))
    /\ UNCHANGED costId

\* A repeated request tests the current cost but never adds a second leg.
\* A refusal changes no cost data either. Only the check memory can change.
\* @type: ($costStartsFact) => Bool;
Replay(c) ==
  \E f \in CostReplays :
    /\ MatchesCost(f)
    /\ safe' := ChecksStillPass(safe, SafeReplay(c, f))
    /\ UNCHANGED <<costId, amount, revision, ledger>>

\* Next permits any applicable change, replay or pause. UNCHANGED also
\* permits a pause when the examples have no further form for a revision.
\* @type: Bool;
Next ==
  \/ \E c \in CostStarts : c.costId = costId /\ (Change(c) \/ Replay(c))
  \/ UNCHANGED <<costId, amount, revision, ledger, safe>>
=============================================================================
