# Model verification

Use this guide when you add or review a model under `verification/`.
A model checks a stated abstract system. It does not prove the whole application.
Keep the claim, the source evidence, and the limits together in the review.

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

Declare the state, events and laws in TypeScript.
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

## Read a walkthrough before the formal model

The generator writes one page for each maintained module.
A page uses everyday words.
It names the model rules and the production TypeScript declarations that supply
the facts.
It also shows the example values.

Do not edit a generated page.
The page comes from a guide under `scripts/model-guides/guides/`.
Run `deno task model-guides` to write the pages to `docs-output/models/` for a
local preview.
The GitHub Pages build publishes the same pages at
[`/models/`](https://chobbledotcom.github.io/tickets/models/).

`deno task check:model-guides` fails when:

- a guide names a rule or a declaration that no longer exists.
- a rule has no step.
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

A newcomer must understand the TypeScript specification without a separate guide.
The TLA entry point must name that specification.
Put each explanation on or directly above the code that it explains.
Use Simplified Technical English. Explain domain words before formal notation.
Define the application nouns before you use them in a rule.
A simpler verb does not explain an unknown concept.
Explain what an attendee, slot, payment row, or ledger leg represents in that file.
Do not assume that a newcomer knows the data model.

Explain example identities as well as their types.
For example, slot one and slot two name separate listings in the capacity model.
State their limits and explain why the model needs two listings.
Distinguish people, places, line rows, and stored totals.
Define each state label in application terms.
Use a small numerical example when it makes a quantity or law clear.

Each model must explain:

| Location | Required explanation |
| --- | --- |
| Header | State the real operation, the bad outcome, and one concrete example. |
| Imports and facts | Name the data producer and the production functions that supply its facts. Separate observed, derived, and assumed facts. |
| Variables | Explain each value, its units, and whether it represents stored data or a model-only record. |
| Helpers and laws | Explain the business meaning and the failure that each rule detects. |
| `Init` | State where the model starts relative to the real operation. |
| Actions | Explain the guards, the changes, and the result of a refusal. |
| `Safety` | Explain the combined claim and the initial and inductive checks. |
| `Next` | Explain the possible events, the choice between them, and steps that change no value. |
| Limits | State the selected domain, assumptions, and boundaries that require separate tests. |

Explain notation near its first important use in each file.
For example, explain that a prime names the value after a step.
Explain that `==` defines a rule rather than an assignment.
Explain that a model describes possible states, not a program that performs its steps in order.
Put each variable explanation directly above its type annotation.
Explain that an existential choice permits any matching fact, not only the first.
Distinguish a rule over every generated fact from a rule over the current state.
Identify a flag that retains a failed check as model evidence, not application data.

Keep source paths and symbols as evidence, not substitutes for an explanation.
Read the producer and relevant production code before you describe their relationship.
Do not copy an existing diagnosis or claim without that check.
Replace a misleading comment instead of an extra comment that contradicts it.
Do not narrate each assignment or repeat the same explanation above every clause.
Keep Apalache type annotations directly attached to their declarations.
Use the words "type annotation" in prose, not a reserved annotation marker.
The checker reads those markers even inside explanation comments.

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

Check that the initial states and important actions exist. An empty fact set, an
impossible guard, or an invariant that excludes the bad input can make a check
vacuous. Check source and target coverage, refused edges, and reachable examples
in generator tests. A clean checker result alone does not establish non-vacuity.

Every model declaration needs named negative controls. Each control must produce
an invariant violation and a trace. A parser error, checker crash, timeout, or
missing trace is an execution failure, not a successful control. A control that
changes no fact must fail the run.

Use an initial control for corrupted domain or accounting facts. For example,
negative outstanding units must violate initial safety. They must not disappear
because the induction premise excludes them. Use step controls for an unsafe
transition. Model-level fact corruption checks whether the invariant detects a
bad fact. Producer-level fault injection checks whether a production defect
reaches the facts at all. Use both where that boundary matters.

### Reduce a step control to the facts that its law reads

The work of the checker grows with every fact in its input. A step law reads
few facts. A step control on the complete facts uses most of its time on facts
that the law does not read. A reduced control keeps only these facts:

- the facts that the fault changes
- the facts in other tables that the law of those facts reads
- the facts that give the step a start state

A reduced control has two checks:

- The scope check gives the checker the kept facts before the fault. The
  checker must accept them.
- The control check gives the checker the same facts with the fault. The checker
  must produce an invariant violation and a trace.

The scope check shows that the reduction breaks no law. Thus the fault is the
cause of the violation. If the kept facts give the step no start state, the
control check finds no violation, and the run fails.

A reduced control shows that the law refuses the fault. It does not show that
the checker finds the fault among the complete facts. Keep one step control on
the complete facts in each model for that evidence. Do not reduce an initial
control or a control that removes a fact. Coverage reads the complete facts.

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
The scope check of a reduced control has a separate work directory also.
The two proof phases read equal copies of the clean input.
No check shares a work directory with another check.

The runner sets the number of Apalache processes from the machine.
The number is half the cores, with 6 GiB of free memory for each process.
One worker is permitted when either budget has only one place.
The runner fails before it starts a producer if less than 6 GiB is free.
When one process completes, the next queued check starts.
Each completed check reports its duration.

Each producer has a 15-minute limit. Each checker command has a 30-minute
limit. The checker version command has a one-minute limit.
At the limit, the runner sends a stop signal. It allows five seconds for exit,
then sends a forced stop signal and allows five more seconds for exit.
A timeout is a failure, even if the output contains a counterexample.
The error retains the command output and names the work directory.
The pull request workflow runs one `model-checks` job for each model, with a
30-minute limit. A `model-plan` job lists the models
from the registry. The required `checks` job runs last. It fails unless the
`static` job and every model job passed.
Each model job reads its runner from the Actions variable that `scripts/verify-models/runners.ts` names.
When that variable is unset, the job runs on `ubuntu-latest`.
A model that the file does not name uses `RUNNER_2`.
A runner costs per minute in proportion to its cores. A larger runner pays only
when the model finishes at least twice as fast. `SubscriptionLifecycle` uses that runner.
A test fails when the file names a model that the registry does not hold.
The model jobs do not use devenv. The `setup-model-tools` action runs
`scripts/ci/setup-model-tools.sh`, which installs Deno, Java, and Apalache.
The script checks each download against a SHA-256 hash. A test holds the Deno
version and the Apalache release to the pins in `devenv.nix`.

The runner records each pass in `.verify-models-passes/`.
The name of a record is a hash of the checker name and version, the command,
the runner source that accepts a result, and the TLA files of the check.
A change to one of these runs the check again.
The checker gives one verdict for one input, so a check with a record does not run again.
The runner removes a record that no run used for 30 days.
The runner still plans both proof obligations and every declared negative control.

The `Model checks` workflow runs the same task each night and restores no pass cache.
It finds a change to the checker environment or the machine.
It saves the passes of each model that passes, under a key that the pull request
workflow restores. A cache that a branch saves is not visible to other branches.
A cache that the default branch saves is visible to all branches and to the merge queue.
A new branch and a merge queue run therefore skip every model that has the same inputs as `main`.
A plan job runs `deno task verify:models --list`, which prints the model names
as JSON. The workflow starts one job for each name. Each job runs on its own
runner and runs `deno task verify:models --model <name>`. The jobs run in
parallel, and one failed model does not stop the others.

If a check fails, the runner stops new work and awaits the active processes.
It propagates the failure and retains the input and checker artifacts.
A successful run removes its temporary directories.

## Where each claim belongs

### Finite moves in TypeScript

Read `refundMachine` in `scripts/verify-models/two-workers.ts`.
It uses the production claim decision, grant and settlement.
The stored owner comes from the returned claim.
Each run also has its own history.
After a takeover, the old run can still return.
If it can release the row, the new run stays active without a stored claim.

`notificationMachine` in `scripts/verify-models/notification-flag-lease.ts`
runs the claim, restore and clear operations against an isolated database.
It reads both flags after each write.
A worker can return just one side.
The other worker can take that side but cannot return the first worker's other side.

For these models, `scripts/verify-models/finite.ts` accepts only finite scalar domains.
A move names the values it needs in `when` and the changes in `write`.
Omit a field from `when` to permit any value.
Omit it from `write` to preserve it. An empty write represents a refusal.
Two moves with the same guard give the checker two choices.
Each entry in `forbidden` names a combination that must never hold.
For example, a stored owner of `none` must not coexist with an active worker.

The translator writes the following operators into the data module:

- `InitialValues` assigns every field its initial value.
- `InDomain` bounds each field. `Allowed` excludes every forbidden combination.
- `Advance` permits every declared move.
- `State` lists the fields that a pause must preserve.

The translator does not compute which states the model can reach.
Apalache checks the initial assignment and preservation from any allowed state.
The walkthrough includes the TypeScript declaration itself.
The tests in `test/scripts/verify-models/` read the emitted choices independently.
Keep a real database test for races. A worker label does not prove a lock.
A successful release does not prove that the provider sent the money once.

### Symbolic moves in TypeScript

Read `scripts/verify-models/sealed-order-rules.ts` and
`scripts/verify-models/subscriptions/lifecycle-rules.ts`.
The producers supply observations, not an order of execution.
The declarations in `scripts/verify-models/symbolic.ts` translate the laws into the same data module as the observations.
The TLA entry points connect `Init`, `Safety` and `Next` to these rules.

- `machine` declares the state fields and their types. `start` needs a value for every field.
- `step` takes a guard and the fields to change. Each expression reads the state before the step.
- `choose` permits any member of a domain. Nested choices have separate names.
- `facts` describes an observation table. `indexed` selects a row by its position in the table.
- `every` requires all members to pass. `some` needs at least one witness.
- `matchingValues` extracts a field from the rows that meet a condition.
- `select` gives a symbolic choice between two values. Do not use a JavaScript conditional on a symbolic value.
- `stillPass` uses `ModelRules` to retain an earlier failure.

For example, `SealedOrder` joins a callback to the bundle, row and ledger that the previous step left.
It adds the observed ticket change to the cumulative count.
A duplicate ticket must reach the safety check. Do not exclude it with a guard.
A separate provider clock permits either cleanup job at the same age.
`SubscriptionLifecycle` joins a command to both status words and both renewal counts.
A failed invoice read can leave Stripe ahead of the local row.
A later check must see that gap.

`test/scripts/verify-models/symbolic.test.ts` compares a small independent state table with the emitted predicates.
The reader in `symbolic-reader.ts` treats an assignment as a comparison against a candidate successor.
It does not call the translator to calculate the answer.
`model-histories.test.ts` also checks real joins and deadlines in the generated relations.
These checks cover selected expressions and histories. They do not prove that the translator preserves all specifications.
Run Apalache on the actual output, with the negative controls, after each translator change.

### Direct TypeScript evidence

Use these tests instead of a model that inspects one result at a time.

| Operation | Evidence |
| --- | --- |
| Replay after loss of a temporary payment row | `SealedOrder` observes callbacks. `test/integration/webhook-price-signature-trusted-and-mismatch.test.ts` changes the price or deletes the listing before replay. |
| Checkout composition | `test/shared/checkout-pricing/composition.test.ts` checks the actual ticket prices, fees and balances. |
| Largest remainder split | `test/shared/largest-remainder.test.ts` compares the allocator with exact arithmetic for selected inputs. |
| Door scan | `test/features/admin/door-scan.test.ts` checks admissions, split rows and refusals. |
| Modal focus and lifecycle | `test/ui/client/admin/modal-lifecycle.test.ts` explores reachable screens through the reducer. |
| Hidden answers | `test/scripts/verify-models/hidden-answers.test.ts` checks stored answers and rollback. |
| Payment review, SumUp recovery and joint payment state | The machine tests in `test/shared/payment/` check real transitions. `test/test-utils/payment-seam.test.ts` checks the write guards. |
| Square link expiry | `test/shared/db/prune/square-retention.test.ts` checks both orders of cleanup and a paid reply. |
| Subscription checkout, renewals, cancellation and records | `test/scripts/verify-models/subscriptions/` checks production commands, invoice amounts, record identities and stored results. |
| Attendee and shared group capacity | `attendee-capacity.test.ts` and `shared-group-capacity.test.ts` under `test/scripts/verify-models/` check admission, stored totals, refused batches and rollback. |
| VAT and refund reversals | `test/shared/tax/ledger.test.ts` and `test/shared/refund-ledger/plan/` check tax transitions, signed amounts, reversals and replay. |
| Service costs and invoices | `test/shared/db/attendees/servicing/service-cost-history.test.ts` checks correction plans with synthetic transfer IDs. `test/shared/db/attendees/balance.test.ts` checks invoice writes. |
| Stock allocations, supply, kit reservations and catalogue impact | Direct tests check the stored effects of command sequences, including refusals. |
| Stock item and location commands, kit and listing links, record extras | Direct tests compare the complete affected records and their identities. |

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
   Context is limited to TS, JS, and TLA source under `src/`, `scripts/`, and
   `verification/`. Do not use escaping paths, symlinks, environment files,
   credentials, databases, customer records, or generated facts as context.
   Reading registry metadata must not execute a producer or load application IO.
4. Add deterministic generator and fault-injection tests for the evidence
   boundary. Add real negative controls for the claimed laws.
   Exercise each registered producer and control in direct tests.
   Assert the affected business facts. Do not rely on a model subprocess for coverage.
   Use isolated temporary directories for file fixtures. Keep fixtures outside maintained source roots.
5. Use the pinned devenv environment and the repository's check-run procedure
   from `AGENTS.md`. Run the commands below. Inspect traces and artifacts, not
   only exit codes. Report the commands actually run and their results.
   If the owner delegates checks to CI, inspect the results for the exact pushed commit.
6. Review independent oracles, domain bounds, identity loss, non-vacuity, SQL
   boundaries, and model joins. State unresolved assumptions in the review.

```sh
deno task check:tla
deno task verify:models
deno task cpd:tla
deno task grade:code verification/TwoWorkers.tla
deno task grade:code verification --no-jev
```

`check:tla` checks registration, module identity, model/helper classification,
control declarations, and allowed context paths and files. It has no baseline or
ignore list. It does not parse all TLA semantics or prove production fidelity.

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
