# Model verification

Use this guide when you add or review a model under `verification/`.
A model checks a stated abstract system. It does not prove the whole application.
Keep the claim, the source evidence, and the limits together in the review.

## Where things live

| Location | Role |
| --- | --- |
| `verification/*.model` | Controlled-English specifications for each maintained safety model. |
| `verification/*.tla` | Thin TLA entry points (`Init`, `Safety`, `Next`) and shared `ModelRules.tla`. |
| `scripts/verify-models/compiler/` | Shared `.model` parser, finite and symbolic compilers, and TLA emitter. |
| `scripts/verify-models/runner/` | Apalache runner, pass cache, worker budget, and counterexample explanations. |
| `scripts/verify-models/conformance/` | Independent `Translator` conformance examples, oracles, and mutants. |
| `scripts/verify-models/fixtures/` | Shared isolated database and checkout helpers for model producers and tests. |
| `scripts/verify-models/models/<name>/` | Per-model declaration, vocabulary bindings, rules, observations, and controls. |
| `scripts/model-guides/` | Walkthrough generator and `check:model-guides` validator. |
| `scripts/check-tla/` | Static checker for registration, `.model` bindings, and symbolic TypeScript rules. |
| `test/scripts/verify-models/` | Compiler, runner, conformance, and per-model tests that mirror `scripts/verify-models/`. |

## Decide what needs a proof

Start with a failure that a buyer or operator can suffer.
Write the smallest sequence that exposes it.
Name the production function that makes each decision and the write that makes it durable.
Use [Formal Methods Theater](https://buttondown.com/hillelwayne/archive/formal-methods-theater/)
as a review prompt.

| Question | Evidence to prefer |
| --- | --- |
| Does one call give the correct result? | A TypeScript test of the call with an independent expectation. |
| Does a calculation work across a range? | Deterministic property tests with exact arithmetic and boundary examples. |
| Can a write leave partial state? | A database test that forces the later write to fail and reads the stored result. |
| Can a replay, delay or different event order break a rule? | A state model with an invariant across steps, plus tests at the real boundary. |

Reject a model that only visits prepared rows and remembers whether each row passed.
A loop over test cases does not make a state machine.
If direct tests answer the whole question, use them.
Before you remove a model, match each useful claim to a test of the real operation.
Remove the unused producer, controls and guide with the model.

Account for each invariant, action, input domain, order, assumption and negative control.
Name the replacement assertion and its limits.
Classify each claim as preserved, strengthened, redundant or theatrical.
If a useful claim has no replacement, restore it or get explicit approval for the loss.
The [proof preservation audit](proof-preservation.md) gives the evidence for the 30 retired models.

## Review the mechanics, not only the result

Start with the English specification in `verification/`.
Read the TypeScript definitions to check how the words select states, events and laws.
Use the production machine declaration when one exists.
Keep the expected law independent of the decision under test.
The author must show which step reads a fact from the previous step.
Name the fields that a refusal preserves.
Keep business decisions out of handwritten TLA.
If a rule needs a new operation, add that operation to the translator and test its meaning first.

The translator must preserve every permitted choice, guard, update and refusal.
Reject unsupported expressions. Do not accept arbitrary code as a rule.
Check the initial state, successors and verdicts against small independent examples.
Include an unsafe example and two events that can occur in either order.
An output snapshot cannot establish that the translation preserves the meaning.
Review a change to the translator against every model that uses the changed operation.

For each claim, ask what happens if the production decision becomes wrong.
Show a test that detects the fault through the production boundary.
A change to a prepared record only tests the law that reads that record.
It does not test the code that supplies the record.
A value that the producer sets to the expected answer cannot prove that answer.

A reviewer must be able to explain the bad outcome, the permitted steps and the assumptions without help from the author.
Compare the readable rules with the checker input.
A guide check verifies names and coverage, not agreement between prose and mathematics.
Do not accept a proof on the strength of a green job or an assistant's report.

## Read the executable specification

- [Subscription lifecycle](../verification/SubscriptionLifecycle.model)
- [Sealed order](../verification/SealedOrder.model)
- [Two refund runs](../verification/TwoWorkers.model)
- [Notification recovery](../verification/NotificationFlagLease.model)

A Cucumber scenario gives one path through the application.
A model gives the choices that the checker can make at each step.
The order of the actions in the file does not prescribe a sequence.
For example, Stripe can take a payment before the next check.
The ledger can lag until the booking ends.

```text
Invariant: Never invent money
  Recorded renewals must not exceed paid renewals

Invariant: Never lose a final payment
  When the booking has ended
  The booking status must match the Stripe status
  Recorded renewals must equal paid renewals
```

Change `must not exceed` to `must equal` in the first rule.
The model now rejects that gap even for a live subscription.
The tests in `test/scripts/verify-models/models/subscription-lifecycle/language.test.ts` check this difference in the generated predicates.

### Write a rule

Start `verification/<Module>.model` with `Model: <Module>`.
Write each heading at the left margin. Indent each instruction by two spaces.
Use one instruction per line. Give each section a distinct title within its kind.

| Heading | Purpose |
| --- | --- |
| `Assume` | State a premise such as serial commands. This note does not filter states. |
| `Outside` | Name a limit or a separate test. This note does not change the proof. |
| `Domain` | Name the possible values and their units. |
| `Initially` | Give the starts and the evidence that they need. |
| `Action` | Name the inputs, guard, possible results and changes. Unmentioned fields keep their values. |
| `Law` | Check the result of a particular action. A failure must not prevent the action. |
| `Invariant` | State what must hold at the start and after every permitted step. |
| `Fault` | Name a deliberate error. Use `Reject the initial state` or `Reject the step`. |

Use all seven required kinds. Add `Law` for a separate check on an action.
Only `Assume` and `Outside` take no instructions.
In `SealedOrder`, the delivery laws check the reply at the time of delivery.
The history invariant checks that no step lost an earlier failure.
Keep expected results separate from the observations that supply the next state.
Never omit an observation because it breaks the rule.

The grammar in `scripts/verify-models/compiler/language.ts` uses exact phrases, not an interpreter for arbitrary English.
Each model supplies a typed vocabulary. A slot selects one value from a finite list.
For example, `must equal` selects equality for the two counts.
Use a plain string for a fixed instruction. Use `phrase` for an instruction with slots.
A fixed instruction names a rule that the TypeScript code implements directly.
The parser requires the instruction but cannot check that the code does what it says.
For example, the notification producer checks the captured flags against the database before it emits the moves.
That check can stop the job. It is not a condition that lets Apalache skip a claim.
Test these fixed rules at the point that supplies or checks the evidence.
The compiler rejects unknown, ambiguous, duplicate and absent rules.
Each fault must select one registered producer with an independent trace pattern for the same phase.
These checks precede the pass cache.

To extend the vocabulary, define the phrase and its slots in the model's `language.ts` file.
Connect its values to a guard, update or comparison.
Keep observation joins and exact witness fields in TypeScript.
Test a change of words against an independent reader of the emitted model.
Check that a prohibited step stays absent and that a permitted step stays possible.
Keep the original history tests and fault witnesses independent of the vocabulary.

### Read a counterexample

The report translates the fields in the actual checker trace.
An initial failure shows one state. A step failure compares two states.
The first state of a step satisfies the safety law but can be unreachable from checkout.
The trace does not establish a path to that state or identify a unique action.
A fault name describes the deliberate change, not a diagnosis of an unexpected failure.

## Read a walkthrough before the formal model

The generator writes one page for each registered model and helper.
A page uses everyday words.
It names the model rules and the production TypeScript declarations that supply
the facts.
It also shows the example values.

Do not edit a generated page.
The specification supplies the scope, actions, safety rules and faults.
The guides under `scripts/model-guides/guides/` add examples and source links.
In each step, list the exact English headings in `rules`, for example `Action: Restart`.
Map each fault to the step that explains the risk. Include the TLA rule names for the wrapper.
The guide reads `Assume` and `Outside` directly from the specification.
Run `deno task model-guides` to write the pages to `docs-output/models/` for a
local preview.
The GitHub Pages build publishes the same pages at
[`/models/`](https://chobbledotcom.github.io/tickets/models/).

`deno task check:model-guides` fails when:

- a guide names a rule or a declaration that no longer exists.
- an executable section, a fault or a TLA rule has no step.
- the fault list and the registered controls disagree.
- a guide names a production file outside the model's review context.

Repair a finding in this order.
First read the changed rule or declaration.
Then update the guide.
Then run `deno task model-guides` to review the page.

## State the claim before you write the model

Write down:

1. The production functions and writes that the claim covers.
2. What each abstract state, event, identifier, and amount means.
3. The safety law and the conditions under which it must hold.
4. The selected domain and the cases outside it.
5. The assumptions that the generator and checker cannot establish.
6. The database, provider, and scheduling tests that check the remaining boundary.

Separate these three kinds of fact:

| Kind | Meaning | Example |
| --- | --- | --- |
| Observed | A production call or stored read returned this value. | A capacity write affected one row. |
| Expected | A separate rule says this value must hold. | A refund leg must invert its recorded original. |
| Assumed | The model takes this condition as an input. | A provider reply is truthful, or a clock cutoff has the stated meaning. |

Do not label a reconstructed value as an observation. Name the source call for
an observation. Explain how you derive an expectation. Record an assumption even
when it is reasonable. A registry context entry makes source available for
review. It does not prove that a model matches that source.

## Explain the model beside its code

A newcomer must understand the English rules without a separate guide.
Give the English file and the TLA entry point the same module name.
Put each explanation on or directly above the code that it explains.
Use Simplified Technical English. Explain domain words before formal notation.
Define the application nouns before you use them in a rule.
A simpler verb does not explain an unknown concept.
Explain what an attendee, slot, payment row, or ledger leg represents in that file.
Do not assume that a newcomer knows the data model.

Explain example identities as well as their types.
For example, `w1` and `w2` in `TwoWorkers` represent two refund runs, not two payment rows.
One run can return after the other takes its expired claim.
Distinguish people, places, line rows, and stored totals.
Define each state label in application terms.
Use a small numerical example when it makes a quantity or law clear.

Put the evidence where a reviewer can check it:

| Location | Required explanation |
| --- | --- |
| `Assume` and `Outside` | Define the premises and the cases that need separate tests. |
| `Domain` and `Initially` | Give the units and possible starts. Distinguish a stored value from evidence that only the model keeps. |
| `Action` | Say which inputs permit the change. Name the result of a refusal and the fields that it preserves. |
| `Law` and `Invariant` | Distinguish a check on one response from a claim about every safe state. |
| `Fault` | Name the broken behaviour and the check that must detect it. |
| TypeScript vocabulary and producer | Identify the source of each observation. Explain the independent expectation and how the fields join. |
| Walkthrough | Show one concrete example of the risk. Link each step to its English rules and the relevant source. |

Keep the TLA entry point small. It connects the generated rules to `Init`, `Safety` and `Next`.
Do not repeat the business rules in the wrapper.
Explain a new translation operation once beside its implementation and test its output independently.
Distinguish a choice of any one matching observation from a check on every observation.

Keep source paths and symbols as evidence, not substitutes for an explanation.
Read the producer and relevant production code before you describe their relationship.
Do not copy an existing diagnosis or claim without that check.
Replace a misleading comment instead of an extra comment that contradicts it.
Do not narrate each assignment or repeat the same explanation above every clause.
The generator must keep each Apalache type annotation next to its declaration.

A helper module explains its operators and caller obligations instead of an invented lifecycle.
A model must not claim that a safety check establishes eventual completion.
A selected finite domain does not establish the claim for all production inputs.
Generated decision facts do not establish database atomicity, provider truth, or race safety by themselves.

## Write assignments and actions clearly

The generated module must extend `Apalache` directly or through `ModelRules`.
Translate each deterministic state update as `x' := e`.
For a nondeterministic update, write `\E v \in S: x' := v`.
Keep every permitted choice in `S`. Write `x := e` in `Init`.
Use `x' := x` for an omitted field. Use `UNCHANGED State` for a pause.

Prefer separate actions to an `IF-THEN-ELSE` that selects an action.
Keep each branch condition as an explicit guard.
For `IF C THEN A ELSE B`, preserve `(C /\ A) \/ (~C /\ B)`.
For nested branches, retain every condition that earlier branches exclude.
Join the actions with `\/`. Do not add or remove permitted transitions.
An `IF-THEN-ELSE` can still compute a value or a state predicate.
Keep dependent conditions together when separate actions obscure their meaning.

## Build facts that can expose a fault

Execute the production decision or transition. Preserve refused outcomes as
well as accepted outcomes. Project exhaustive decision unions with an exhaustive
switch or mapped record. A new production case must force a fact rule update.
Do not silently skip a failed transition or replace a missing row with a safe
value. Extraction must fail when the evidence is missing.

Check arithmetic with an independent law. For integer proportional allocation,
derive each floor as `amount * weight div totalWeight` with exact arithmetic.
Check conservation, non-negative outstanding units, caps, and remainder order
separately. Calling the allocator twice is not an independent oracle. Repeating
its floating-point expression can repeat its defect. Safe integer inputs do not
make their product safe. State how zero totals, negative inputs, fractions,
overflow, ties, and exhausted caps are handled.

Choose the domain by risk, not by convenient small numbers. Include zero, one,
exact boundaries, one below and above a boundary, unequal weights, equal
remainders, and large values near arithmetic limits. Include scoped modifiers,
multiple lines, deposits, and rounding where the claim needs them. A selected
finite domain is not a proof for all prices or quantities. Integer model facts
cannot cover fractional inputs by omission.

### Keep identity until the law no longer needs it

TLA sets remove equal records. The record renderer also removes duplicate record
text. Decide whether the table represents distinct events or distinct verdicts.
For verdicts, merging equal records can be correct. For events, keep the event,
row, group, round, pass, or unit identity needed to count and join them.

A correct order total can hide a charge assigned to the wrong listing. A correct
refund total can hide two reversals of one original and none of another. Check
per-item attribution and join completeness before you sum. Do not infer that
all references were classified from a table that contains only returned rows.
Build the expected universe separately and require exactly one outcome for each
member. Document any deliberate loss of identity.

## Check induction and non-vacuity

`deno task verify:models` checks each registered model in two parts:

- At length zero, `Init` must satisfy `Safety`.
- At length one, an unrestricted state satisfying `Safety` takes a `Next` step,
  and the result must still satisfy `Safety`.

The second part starts directly from `Safety`, not from a hand-picked reachable
subset. Together these obligations establish safety for any finite run length
of the supplied abstract system, when the obligations succeed. A bounded run
from `Init` alone establishes only the checked bound. Neither form expands the
generated production domain or proves that production implements the model.

### Show that each action can occur

A safety proof can pass if a rule excludes every start or drops a dangerous choice.
Compare `Init` with independent examples. Require at least one start.
For **each named action**, test the emitted relation:

1. Give a concrete source that satisfies `Safety`. Show a path from `Init` for a claim about a reachable history.
2. Check that the action permits the exact successor. Include the fields that must stay the same.
3. Check that `Advance` includes the action and permits that step. A pause in `Next` can hide an absent refusal.
4. Reject a close alternative. Change only the fact that distinguishes the two cases.
5. For a refusal, check both the decision and the complete state after it.

For example, `ProviderStep` must permit a change from `active` to `canceled`.
To test that an ended provider cannot reopen, change only the provider status.
A different local status can cause a refusal even without the guard under test.
For a clock, try an age that only the other provider permits.

### Show why each control fails

Each model needs named controls. For each safety claim, choose a fault that exposes the bad outcome.
Use the full model input. The registry declares no separate reduced scope.
Use `initial` for a broken start, such as a missing observation that the initial law requires.
Use `step` for a bad transition from a safe state.
A step check cannot expose a fault that its own safety premise excludes.

For each control:

1. Name the rule or observation to change and the law that must fail.
2. Compare the complete affected data with the clean data. Assert the exact difference and preserve unrelated facts.
   `corruptOneFact` requires exactly one match. For a fault across several moves, specify the whole affected set.
3. Require the clean proof to pass and the faulty input to violate the invariant in the declared phase.
4. Read the actual counterexample. For `initial`, identify the bad start. For `step`, match the safe source and the unsafe result to the fault.

Give each control at least one witness. Each witness lists the fields that must match in each state.
An `initial` witness has one nonempty record. A `step` witness has two, in time order.
For example, `[{ ledger: "booked", row: "none" }, { bookings: 2, safe: false }]` identifies a duplicate after row loss.
If more than one outcome exposes the fault, give each alternative a complete witness.

A report that names a trace is not a trace. Reject an absent, empty, unreadable or unrelated trace.
A checker crash, parse error or timeout is never evidence of a violation.
Two faults can give the same state values. The trace alone cannot distinguish them.
The independent check of the input difference ties that result to the named control.

For example, a duplicate ticket control must affect the replay after the temporary payment row goes.
Look for the live sale at the start and a second place after the step.
A control that edits an observation tests the law, not the producer.
Inject a fault before the production read as well when the claim covers extraction.

These checks concern safety: something bad does not happen. They do not establish
liveness: work eventually runs, retries eventually finish, or a provider replies.
A liveness claim needs explicit scheduling and fairness assumptions and a
separate suitable check. Lease expiry does not cancel a request in flight.

## Execute checks within machine resources

The runner prepares the facts of each model in a separate process with
`--expose-gc`. Thus the producers of two models can run at the same time.
Inside one model, the producers run in registry order and never overlap.
Some producers replace shared database state.
Each proof phase and each negative control has a separate work directory.
The two proof phases read equal copies of the clean input.
No check shares a work directory with another check.

The runner sets the number of Apalache processes from the machine.
The number is half the cores, with 6 GiB of free memory for each process.
One worker is permitted when either budget has only one place.
The runner fails before it starts a producer if less than 6 GiB is free.
When one process completes, the next queued check starts.
Each completed check reports its duration.

Preparation of one model has a 15-minute limit. Each checker command has a 30-minute
limit. The checker version command has a one-minute limit.
At the limit, the runner sends a stop signal. It allows five seconds for exit,
then sends a forced stop signal and allows five more seconds for exit.
A timeout is a failure, even if the output contains a counterexample.
The error retains the command output and names the work directory.
The pull request workflow uses a `model-plan` job to restore the shared pass
cache and run `deno task --quiet verify:models --plan`. That command prepares
every model and prints only the models with a cache miss. The `model-checks`
job runs only for those models, with a 45-minute limit. Each checker still has
a 30-minute limit. If every check hits the cache, `model-checks` skips and zero
model runners start. The required `checks` job runs last. It fails unless
`static` and `model-plan` passed, and `model-checks` either passed or skipped
because `model-plan` found no uncached model.
Each model job reads its runner from the Actions variable that `scripts/verify-models/runner/runners.ts` names.
When that variable is unset, the job runs on `ubuntu-latest`.
A model that the file does not name uses `RUNNER_2`.
`SubscriptionLifecycle` uses `RUNNER_8`. Compare the cost per check, not only the time per check.
A test fails when the file names a model that the registry does not hold.
The model jobs do not use devenv. The `setup-model-tools` action runs
`scripts/ci/setup-model-tools.sh`, which installs Deno, Java, and Apalache.
The script checks each download against a SHA-256 hash. A test holds the Deno
version and the Apalache release to the pins in `devenv.nix`.

The runner records each pass in `.verify-models-passes/`.
Each job prepares its models before it checks the cache.
A pass applies only when all these inputs match:

- The Apalache version and command.
- The names and contents of all TLA files for the check.
- The kind of check and the expected counterexample for a fault.
- The code that accepts a proof or counterexample and its dependencies.

A change to any of these inputs requires a new result.
A new runner size, a comment or a producer edit that leaves these inputs intact does not cancel a pass.
The words that explain a trace do not decide the verdict. A change to those words alone preserves the pass.
The job keeps the verdict code in memory. The GitHub Actions cache holds only empty files that record passes.
A cached pass records an earlier result, not a fresh execution or a copy of the trace.
The runner removes a record that no run used for 30 days.
The runner still plans both proof obligations and every declared negative control.

The `Model checks` workflow runs the same task each night. Each attempt starts without cached passes, even on a rerun.
It finds a change to the checker environment or the machine.
A push to `main` restores the shared pass cache and runs only uncached models.
Each passing `model-checks` job uploads its passes as an artifact. The
`save-passes` job merges those passes into the shared pass cache on `main`,
which every branch and the merge queue restore.
A new branch and a merge queue run therefore skip every model that has the same inputs as `main`.
The `plan` job runs `deno task verify:models --list` on nightly and manual runs,
or `deno task verify:models --plan` on pushes to `main`.
The JSON array contains one entry per uncached application model and one for `Translator` if uncached.
Each entry names the `model` and `runner`.
The workflow starts one job for each listed model. Each job runs on its own
runner and runs `deno task verify:models --model <name>`. The jobs run in
parallel, and one failed model does not stop the others.

If a check fails, the runner stops new work and awaits the active processes.
It propagates the failure and retains the input and checker artifacts.
A successful run removes its temporary directories.

## Check the translator

Run `deno task verify:models --model Translator` to check the compiler alone.
Both the required pull request matrix and the nightly jobs include this check.
The translator job has four small examples:

- `FiniteSample` checks domain limits, forbidden states, partial updates, refusal and two choices for one source.
- `SymbolicSample` checks guards, arithmetic, conditional updates, nested quantifiers and table access.
- `WordSample` checks strings, empty sets and tables, record filters and nested choices that depend on state.
- `PageSample` checks exact set membership, the count, legal indices and all 65 lookups across three pages.

Each of the first three examples has 12 states.
An independent TypeScript table lists the permitted pairs.
Apalache checks all 144 pairs per example. It also tries candidate values outside the domain.
A copy of each rule checks assignment syntax, then treats assignments as equalities against candidate fields.
The copy leaves quoted text intact.
The step check executes the original `Advance` and compares its result with the table.
A step that keeps the same state must also occur in the table.
One fault adds such a step inside the domain. Another sends the result outside the domain.
The finite example starts from English instructions.
One fault changes the first level in English and keeps the independent table intact.
Each other fault changes one emitted fragment.
Each fault must produce a trace that names the failed comparison.
These finite examples do not establish equivalence for arbitrary specifications.

## Translate the English rules in TypeScript

Use a finite machine for lists of concrete moves.
Use symbolic rules for expressions over the current state or a choice of observations.
Both forms need state fields, a complete start, at least one action and a safety law.
Both forms preserve each field that a step omits.

Use these rules for names and values:

- Start a name with an ASCII letter. Use only ASCII letters, digits and underscores after it.
  Apply this rule to modules, tables, fields and actions. The translator reserves `bound` followed by a digit for local names.
  Keep `index` free for table access. The job name `Translator` belongs to the conformance checks.
- Do not use TLA keywords such as `IF` or `LET`, imported operators or generated names.
  Keep state fields and actions distinct from each other and from operators such as `Init`, `State` and `Advance`.
  A table called `Moves` also needs names such as `MovesCount`, `MovesIndices` and `MovesAt`.
- Use strings, booleans or safe integers. A string is a literal, not a fragment of TLA.
  Match each record to its schema. Supply every declared field, no extra fields and no implicit defaults.

### Finite moves in TypeScript

Read `refundMachine` in `scripts/verify-models/models/two-workers/model.ts`.
It uses the production claim decision, grant and settlement.
The stored owner comes from the returned claim.
Each run also has its own history.
After a takeover, the old run can still return.
If it can release the row, the new run stays active without a stored claim.

`notificationMachine` in `scripts/verify-models/models/notification-flag-lease/model.ts`
runs the claim, restore and clear operations against an isolated database.
It reads both flags after each write.
One recovery can return just the email. Another recovery can then claim it.
The model permits a combined return only when one recovery holds both sides.
It assumes that the caller returns only sides that it still holds. It does not compare a separate caller identity.
For the selected attendee, `restorePendingFlagStatement` tests only that the flag is zero, not who holds it.

In `scripts/verify-models/compiler/finite.ts`, `domains` gives each field a non-empty list of values of one type.
`initial` assigns one value from each domain. Use only declared fields and values throughout the machine.

- Give each action at least one move. Two moves with the same guard give the checker two choices.
- In `when`, name at least one field. Each named field must equal its specified value.
  An omitted field permits any value in its domain. The empty guard `when: {}` is invalid.
- In `write`, name only the fields to change. `write: {}` preserves the whole state, for example on refusal.
- Give `forbidden` at least one non-empty combination. No state can match all the fields of any one combination.
  For example, `{ owner: "none", w1: "active" }` rules out an active first run without a stored claim.

The translator writes the following operators into the data module:

- `InitialValues` assigns every field its initial value.
- `InDomain` bounds each field. `Allowed` excludes every forbidden combination.
- `Advance` permits every declared move.
- `State` lists the fields that a pause must preserve.

The translator does not compute which states the model can reach.
Apalache checks the initial assignment and preservation from any allowed state.
The walkthrough includes the TypeScript declaration itself.
The tests in `test/scripts/verify-models/` read the emitted choices independently.
Keep a real database test for races. A run or recovery label does not prove a lock.
A successful release does not prove that the provider sent the money once.

### Symbolic moves in TypeScript

Read `scripts/verify-models/models/sealed-order/rules.ts` and
`scripts/verify-models/models/subscription-lifecycle/rules.ts`.
The producers supply observations, not an order of execution.
The declarations in `scripts/verify-models/compiler/symbolic.ts` translate the laws into the same data module as the observations.
The TLA entry points connect `Init`, `Safety` and `Next` to these rules.

`machine` declares types, not bounds. Use `Str`, `Bool` or `Int` for each field.
Unlike a finite machine, a symbolic machine needs an explicit domain for every field in `safety`.
Prefer `machine.domains` with one domain per field. TypeScript can then report an omitted field.
Use `inSet(field, domain)` for a separate bound or `eq(field, constant)` for a fixed value.
In an equality, only the field on the left supplies a bound. `eq(0, count)` tests a value but cannot initialise `count`.
Put each bound at the top level of `safety`, alone or as a required term of `and`.
A bound inside `or`, `not` or `implies` does not suffice. Neither does an inequality.
Include boolean fields and verdict flags. Avoid circular bounds.
For example, the provider can restrict the ages, but the ages cannot then supply the only bound on the provider.
`machine.domains` puts the provider before the ages, even if the schema lists the ages first.
If you write separate bounds, put each field before the bounds that read it.

| Construct | Meaning |
| --- | --- |
| `values(...)` | A non-empty set of scalar choices of one type. |
| `names("Statuses")` | The string set that `tlaSet("Statuses", statuses)` declares in the data module, not the literal word. |
| `facts(name, schema)` | A table of distinct records. `count` counts those records. `indexed` binds a record and its one-based index for a step. |
| `matchesInOrder(actual, expected)` | Both tables must have the same length. Every field in the expected table must agree at every position. |
| `matchingValues(table, keep, value)` | The values that `value` selects from rows that pass `keep`. For example, select ages for the current provider only. |
| `booleans` | The set of both boolean values. |
| `inSet`, `eq`, `neq` | Membership, equality and inequality. |
| `matches(row, expected)` | Each named field of the row must equal the specified value. |
| `machine.domains(spec)` | Each state field must belong to its own domain. |
| `gt`, `lte`, `add` | Greater than, less than or equal to, and integer addition. |
| `and`, `or`, `not`, `implies` | All, any, negation and implication. Give `and` and `or` at least two conditions. |
| `select(test, yes, no)` | A value from one of two branches of the same type. |
| `every`, `some` | All members must pass, or at least one must pass. On an empty set, `every` succeeds and `some` fails. |
| `stillPass(previous, law)` | Both verdicts must hold. A later success cannot erase a failure. |
| `choose(domain, action)` | Any member can supply a start or step. Each nested choice binds its own member. An empty domain permits no choice. |

`start` must assign every field without a read of the state that it creates.
Use literals, facts or independent choices. This restriction includes nested expressions, filters and the domains of initial choices.
Do not spread `machine.state` into a start.
Test required coverage as a law, not a filter that can remove all starts.

`step(guard, write)` reads the state before the step. All assignments take effect together.
Use `unchanged(guard)` for a step that preserves every field.
`start` and `step` capture each assignment at the call. A later change to the input record cannot change the rule.
Use the guard to select inputs, not to reject an observed result that breaks the law.
For example, match a command to the stored status. Check its reply in the law.
Do not assume that the reply is correct in the guard.

Guards and laws require a symbolic `Condition`, not a plain JavaScript boolean.
A state field of type `Bool` is already a symbolic condition. For an unconditional step, use `eq(true, true)`.
For example, this machine permits a close only while the record is open:

```typescript
const m = machine({ closed: "Bool" });
const closed = m.state.closed;
const rules = m.rules({
  start: m.start({ closed: false }),
  safety: m.domains({ closed: booleans }),
  actions: { Close: m.step(not(closed), { closed: true }) },
});
```

The literal `true` sets a field. It does not decide whether the step can occur.
The example shows the grammar only. The domain alone does not prove a business rule.

### The TypeScript subset for symbolic rules

Use ordinary TypeScript to collect concrete facts. The restrictions start when a value represents a model expression.
JavaScript treats an expression object as true. For example, `!closed` disables the step for both values of `closed`.
Apalache sees only the result of that mistake. It cannot restore the absent branch.

- Bind terms with `const`. Group them in plain records and arrays. Read fields by name or use a concrete index.
- Use the translator operations above to calculate a value or decide a condition.
- Write a helper as a function with a visible body. Keep the symbolic type of each parameter, field and result.
- Let TypeScript infer callback parameters from the rule. For an explicit type, use `Condition`, `Value` or `Columns` as appropriate.
- Use `map` and `flatMap` only with a checked callback. Use `Object.values` or `Object.entries` only if the result retains the symbolic types.
- Keep each symbolic field visible in the result. A helper can widen an ordinary label, but not a condition.
- Use named parameters instead of `arguments`. For a loop over terms, bind each item with `const`.
- Do not spread terms across fixed helper parameters. Pass them separately or use a rest parameter for symbolic terms.
- Keep each callback visible. Do not pass a tuple of arguments to a callback operator.
- Do not use a default or an optional field to hide a term. Keep a tuple slot with an unknown type separate from a list of terms.
- Keep symbolic values out of mutable variables, class fields, default parameters and native predicates.
- Do not hide a term behind `unknown`, `any`, an overload or a callable interface. A second typed field cannot protect the first.

`deno task check:tla` follows imports and checks the use of symbolic values. It reports the file and line of a refusal.
If the check cannot establish that a helper preserves a term, use a direct symbolic operation.
The check does not prove arbitrary JavaScript correct. Review the emitted examples and their independent expectations as well.

| Do not use | Use |
| --- | --- |
| `!a`, `a && b`, `a \|\| b` | `not(a)`, `and(a, b)`, `or(a, b)` |
| `if (a)`, `a ? x : y` | `select(a, x, y)` for values, separate guards for actions |
| `a === b`, `a !== b` | `eq(a, b)`, `neq(a, b)` |
| `a > b`, `a <= b`, `a + b` | `gt(a, b)`, `lte(a, b)`, `add(a, b)` |

If an operation has no symbolic form, extend the translator and its conformance tests first.

For example, `SealedOrder` joins a callback to the bundle, row and ledger that the previous step left.
It adds the observed ticket change to the cumulative count.
A duplicate ticket must reach the safety check. Do not exclude it with a guard.
Each provider has its own set of ages. The two cleanup jobs can run at the same age.
The model uses Stripe delivery observations with either clock. It does not verify Square callbacks.
`RefundStep` observes `none` to `refund_pending` in one callback.
It does not check a separate `reserved` to `refund_pending` step or the possible events inside that callback.
See the [proof preservation audit](proof-preservation.md#bookingreplay) for the exact sequence.
`SubscriptionLifecycle` joins a command to both status words and both renewal counts.
The initial check requires one observation for each combination of:

- a check or a cancellation,
- one of three Stripe replies,
- one of eight local statuses and one of eight Stripe statuses,
- zero paid and zero recorded, one paid and zero recorded, or one paid and one recorded.

The 1,152 inputs exclude a recorded renewal without a paid renewal.
The expected table comes from the domains, not the observations.
Apalache compares the six inputs at each position before it accepts the initial state.
One control removes an observation. Another repeats an input in place of a different input.
The second control keeps the count correct. The initial check must reject both.
A failed invoice read can leave Stripe ahead of the local row.
A later check must see that gap.

## Extend the translator checks

A correct safety proof can use an incorrect translation.
The translator needs its own required check, separate from the four application models.
Use small examples with independent expected results. Keep the test readers independent of the emitter.
Read the actual output, not the original rows or an index that the test reconstructs.
`test/scripts/verify-models/compiler/symbolic.test.ts` compares emitted predicates with examples.
The history tests check joins and deadlines in the application models.

Give Apalache the actual generated modules. Check both directions: no extra result and no absent result.
For each small domain, require:

- The exact starts, safe and unsafe states, and all permitted successors. Include choices with identical guards, a refusal and fields that must not change.
- Complete truth tables, equal and unequal operands, negative values, zero and both branches of nested conditions.
- Single and multiple choices, nested names, quantifiers and filters with distinct results.
- A filter and an indexed lookup inside another choice. Give the outer value, inner row and index different roles.
- At least two prohibited combinations. Include a state that violates only one of them.
- Exact record membership, count and legal indices. Check every lookup, including the first and last rows and both sides of each page boundary.
- Tables of equal length with one different input. Also check a shorter table and an exact match.

### Require deliberate translator faults

A mutant is a deliberate change to one translation rule.
The pull request must pass the clean conformance checks and detect every required mutant.
Keep the expectations fixed. Change the translation, not the expected result or the application facts.
For example, reverse an implication, omit a choice from `Advance` or shift a page offset by one.
Require a genuine difference in the result for the intended case.
An unchanged translation, a parser error, a timeout or a crash does not count as detection.
If a mutant survives, block the change and add a case that distinguishes the two meanings.
Give each new operation an independent example and a deliberate fault.
These checks cover the selected examples and faults. They do not prove equivalence for every possible model.

## Direct TypeScript evidence

Use these tests instead of a model that inspects one result at a time.

| Operation | Evidence |
| --- | --- |
| Replay after loss of a temporary payment row | `SealedOrder` observes callbacks. `test/integration/webhook-price-signature-trusted-and-mismatch.test.ts` changes the price or deletes the listing before replay. |
| Checkout composition | `test/shared/checkout-pricing/composition.test.ts` checks the actual ticket prices, fees and balances. |
| Largest remainder split | `test/shared/largest-remainder.test.ts` compares the allocator with exact arithmetic for selected inputs. |
| Door scan | `test/features/admin/door-scan.test.ts` checks admissions, split rows and refusals. |
| Modal focus and lifecycle | `test/ui/client/admin/modal-lifecycle.test.ts` explores reachable screens through the reducer. |
| Hidden answers | `test/shared/db/questions/attendee-answers/hidden.test.ts` checks stored answers and rollback. |
| Payment review, SumUp recovery and joint payment state | The machine tests in `test/shared/payment/` check real transitions. `test/test-utils/payment-seam.test.ts` checks the write guards. |
| Square link expiry | `test/shared/db/prune/square-retention.test.ts` checks both orders of cleanup and a paid reply. |
| Subscription checkout, renewals, cancellation and records | `test/shared/subscriptions/` checks production commands, invoice amounts, record identities and stored results. |
| Attendee and shared group capacity | `test/shared/db/attendees/capacity/booking-rules.test.ts` and `test/shared/group-capacity.test.ts` check admission, stored totals, refused batches and rollback. |
| VAT and refund reversals | `test/shared/tax/ledger.test.ts` and `test/shared/refund-ledger/plan/` check tax transitions, signed amounts, reversals and replay. |
| Service costs and invoices | `test/shared/db/attendees/servicing/service-cost-history.test.ts` checks correction plans with synthetic transfer IDs. `test/shared/db/attendees/balance.test.ts` and `test/shared/db/invoices.test.ts` check invoice writes. `test/shared/db/invoices/flow.test.ts` checks the invoice life cycle. |
| Stock allocations, supply, kit reservations and catalogue impact | `test/shared/db/stock/allocation-evidence.test.ts`, `test/shared/db/stock/kit-reservation-evidence.test.ts`, `test/blackbox/stock/supply-evidence.test.ts`, and `test/shared/stock/catalogue-impact.test.ts` check stored effects and refusals. |
| Stock item and location commands, kit and listing links, record extras | `test/shared/db/stock/item-commands.test.ts`, `location-commands.test.ts`, `kit-links.test.ts`, `listing-links.test.ts`, and `extras.test.ts` compare complete affected records and identities. |

Do not infer a rule for every input or schedule from a set of direct examples.
The stock command and link rules and the subscription rules belong with their callers.

## Join models at real boundaries

For each model pair, name the shared identifiers, units, amounts, and timing.
Show that one model's output satisfies the next model's assumptions. Check that
every relevant row participates in the join and that multiplicity is correct.
Separate passing models do not establish their composition.

Use SQL tests for constraints, affected-row guards, transaction rollback, and
races. Use fault injection at the database boundary for crash windows. Keep
provider contract tests and stored-data scans. A model of valid transitions does
not detect all corrupt stored data and does not establish provider truth.

## Author and reviewer procedure

1. State the claim and limits. Read the relevant focused exemplar.
2. Add the maintained module to `VERIFICATION_MODULES` in
   `scripts/verify-models/registry.ts`. Declare it as a model or helper. A model
   owns its lazy data producer and nonempty named controls with `initial` or
   `step` phases. A helper has no invented machine or control obligations.
3. Declare the generator, local helper, and production source needed for review.
   Include the TypeScript vocabulary. The registry adds `verification/<Module>.model` automatically.
   Do not add that file to the context a second time.
   Use only TypeScript or TLA for other sources under `src/`, `scripts/` or `verification/`.
   Do not use symlinks or paths outside those roots. Keep credentials, customer records and generated facts out of context.
   A registry read must not execute a producer or load application IO.
4. Add deterministic generator and fault-injection tests for the evidence
   boundary. Add real negative controls for the claimed laws.
   Exercise each registered producer and control in direct tests.
   Assert the affected business facts. Do not rely on a model subprocess for coverage.
   Use isolated temporary directories for file fixtures. Keep fixtures outside maintained source roots.
5. Add a walkthrough to `scripts/model-guides/guides/`. Register it in `GUIDES` in `scripts/model-guides/registry.ts`.
   Show a concrete history. Name the production calls, controls, limits and excluded cases.
6. Use the pinned devenv environment and the check procedure in `AGENTS.md`.
   Run the commands below. Inspect traces and artefacts, not
   only exit codes. Report the commands actually run and their results.
   If the owner delegates checks to CI, inspect the results for the exact pushed commit.
7. Review independent oracles, domain bounds, identity loss, non-vacuity, SQL
   boundaries, and model joins. State unresolved assumptions in the review.

```sh
deno task check:tla
deno task check:model-guides
deno task verify:models
deno task cpd:tla
deno task grade:code verification/TwoWorkers.tla
deno task grade:code verification --no-jev
```

`check:tla` checks registration, module identity, model and helper roles, control declarations and context paths.
Each model needs one English specification. A helper cannot own one.
It checks each English instruction against its vocabulary and each fault against the registry.
It also checks how TypeScript rules use symbolic expressions.
It does not establish TLA semantics or prove that the model matches production.

`verify:models` runs the Apalache obligations and declared controls. A checker
error must fail the run. Use the artifact paths in its output to inspect a
failure. No successful run is claimed by this guide.

`cpd:tla` runs the existing jscpd adapter over all maintained TLA models and
helpers at a zero-percent threshold. It preserves diagnostic source locations
and compares tokens without comments. It preserves identifiers, literals, and
prime marks. Its configured minimum token size limits detection. Renamed or
algebraically equivalent rules can escape clone detection. Extract a shared
pure rule when its meaning is shared. Do not merge independent business oracles
just to remove similar text. `deno task cpd` includes the TLA check.

`grade:code` accepts individual TLA files, `verification/`, and mixed source
targets. With no target it still grades `src/`. `--no-jev` makes no JEV request.
TLA uses its own mechanical criteria, not TypeScript or JSX criteria. Existing
JSON, CSV, and batch reporting remain available through the grader's options.

JEV reviews supplied source and declared context. It does not execute a producer
or see generated facts. A missing key or unavailable request must remain visible
as a mechanical-only or unavailable assessment. JEV and all code grades are
advisory. They are not deterministic proof gates and are no substitute for
Apalache, independent arithmetic checks, SQL tests, or evidence from execution.
