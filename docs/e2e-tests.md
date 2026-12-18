# End-to-end and acceptance tests

How this repository writes Cucumber acceptance specifications and the direct
tests that live alongside them. [AGENTS.md](../AGENTS.md) covers everything else.
This file is the detail for anyone writing, migrating, or reviewing a story.

Read [Migrating a test to a story](#migrating-a-test-to-a-story) before turning
an existing test into a Feature — the checklist there exists because the same
mistakes happened repeatedly.

## What Cucumber owns, and what it does not

Cucumber owns user journeys and observable business rules. Direct Deno tests
still own pure logic, properties, schemas, SQL and transaction contracts,
migrations, protocol details, query budgets, concurrency, and test
infrastructure. Never translate a direct technical test into Gherkin when the
TypeScript test is smaller or more exact.

## Test architecture — three categories, no generic e2e bucket

Every test falls into exactly one of three categories. A generic `test/e2e`
bucket is not one of them — each existing e2e test must eventually become either
a Cucumber story or a narrowly scoped direct technical contract test.

1. **Pure unit/property tests** — data in, data out. No database, network,
   filesystem, DOM, subprocess, or real clock. Mirror the source file.
2. **Direct technical contract tests** — exercise the smallest real boundary
   necessary: SQLite, Request/Response, provider transport, DOM, WebCrypto,
   build artifact, module graph, filesystem, subprocess, or concurrency. These
   own SQL constraints, migrations, triggers, transactions, wire protocols, HTTP
   security, cryptographic interoperability, query/resource budgets, and tooling
   contracts. They cannot be replaced by Cucumber or pure tests.
3. **Cucumber acceptance specifications** — one user story or observable
   business rule per Feature, in domain language only. No SQL, route names,
   field names, selectors, mocks, or provider payloads.

**Migrate e2e tests toward Cucumber or direct contracts.** When touching an e2e
test, ask: can the claim be stated as an actor-facing rule without technical
nouns? If yes, move the narrative to Cucumber and delete the old test. Is the
production behavior fully determined by explicit values? If yes, keep or extract
a pure function and test it directly. Does replacing the real boundary stop the
assertion from proving its subject? If yes, keep a direct technical contract
test. Split tests that mix all three concerns by claim rather than duplicating.

**New features need Cucumber coverage when applicable.** A new feature that
introduces an observable user journey or business rule ships with a Cucumber
Feature alongside any direct tests needed for pure logic or technical
contracts. A feature that is purely technical (a migration, a protocol change,
a performance fix, a refactor) does not need one. Cucumber runs count toward
the 100% coverage gate alongside direct Deno tests.

The authored hierarchy is strict:

- A `Feature` is one user story or capability and has exactly one globally
  unique `@story:<id>` tag.
- A `Rule` is one canonical observable product rule and has exactly one globally
  unique `@rule:<id>` tag. Every Scenario belongs to a Rule.
- A plain `Scenario` is one concrete example and has exactly one globally unique
  `@case:<id>` tag.
- A `Scenario Outline` is one coherent family of examples. Its Examples table
  has a unique `case_id` column because individual rows cannot carry tags.
- Every Feature has one known `@owner:`, `@risk:`, at least one `@actor:`, and
  at least one `@edition:` tag. Other tag kinds come from the checked registry.
  Ad-hoc metadata tags are forbidden.
- Feature and Rule descriptions explain their purpose in plain language. Do not
  hide JSON, YAML, evidence paths, or another schema in comments.

Write the smallest scenario that proves the rule:

- Use 3-5 Given/When/Then steps and one action per Scenario where possible.
- Describe the domain and observable result, not routes, SQL, selectors, form
  field names, provider payloads, mocks, or implementation details. A form field
  name is the identifier the markup sends under, such as `admin_level`. It is
  not the word printed on that field's label. Where the site prints a word for a
  thing, the story uses that word — see
  [Name a thing the way the site names it](../AGENTS.md#preferences).
- Keep exact mutation-resistant assertions in the TypeScript step definition. A
  plain-language `Then the payment is refunded once` can assert the exact
  provider call count, stored note, terminal result, and lack of a duplicate.
- Use `Scenario Outline` only for the same rule over a real input family, never
  to combine unrelated facts or reduce line count.
- Validate DataTable rows, DocStrings, custom parameters, and Examples cells at
  the boundary with a typed schema. All table cells begin as strings. Never cast
  and hope.
- Business setup belongs in Given steps. Hooks contain only technical fixture
  setup and cleanup that a reader does not need to understand the rule.
- Every step must match exactly one definition. Undefined, ambiguous, pending,
  skipped, and retried steps fail. The full suite also fails on unused step
  definitions. Focused runs can leave unrelated shared definitions unused.
- **Drive through the real rendered form.** A Cucumber `When`/`Then` that
  submits an admin edit must read the production HTML form, parse its fields and
  CSRF token, and POST exactly what a browser sends. Do not reconstruct the form
  state from database rows — that bypasses the rendering layer that the scenario
  exists to prove. A story built that way stays green when the editor drops a
  field, or emits one that the POST parser cannot consume. Exception: pure
  data-in/data-out rules with no user-facing form action can read state
  directly. When a form is involved, use `extractFormEntries`/`extractCsrfToken`
  against the real served page.

Execution is equally strict:

- Run the pinned official Cucumber API under the repository's pinned Deno, in
  the existing test harness. Do not add Node, run Cucumber through Bun, or make
  another Gherkin runner.
- Use a fresh typed World for every Scenario. Never keep scenario entities in
  module globals or hide the global database client in World.
- Run Scenarios through the bounded Cucumber worker pool. Each worker has its
  own isolate, and every Scenario gets a fresh database and World. Test
  environment changes must use `withEnv` so `Deno.env` and the worker's
  `process.env` stay aligned. Do not add retries. A pass after retry is still a
  flaky failure.
- Reuse the existing golden database, stripe-mock, static assets, encryption,
  browser, cache reset, and cleanup mechanisms. Extract one hook-free fixture
  when Cucumber and Deno hooks need the same lifecycle. Never maintain two.
- Cucumber Messages NDJSON is the generated machine result. HTML and JUnit are
  reports. Generated AST, Pickle, Messages, and report files are never sources
  of truth and are not committed.
- Stable repository IDs come only from authored tags. Cucumber AST/Pickle IDs,
  names, paths, and line numbers are not durable IDs.
- Screenshot evidence uses those authored story, rule, and case IDs plus a
  separate stable capture ID. Its public contract is
  `reports/evidence/manifest.json` with files under `reports/evidence/assets/`.
  Raw Cucumber Messages stay generated and private.
- A capture that is always at one address declares it. A capture of a page the
  story only finds an address for while it runs declares no address, and the
  story hands the finished one over by capture ID with `leaveEvidencePage`.
- Cucumber runs count toward the 100% line and branch coverage gate alongside
  direct Deno tests. Keep direct tests for pure logic and technical contracts
  that a story cannot prove alone.
- A migration is a replacement: delete the old narrative test in the same
  change. Temporary old/new comparison is allowed while developing, but no PR
  merges with two paths for one behavior.
- New shared steps must be reused by the current story or an immediately
  included second story. Do not create a speculative vocabulary.

## Running the specs

- `deno task specs [--coverage]` — every Feature through the shared harness
  (with `--coverage`, collects V8 coverage across parallel Deno workers)
- `deno task specs:files <feature>... [--tags <expression>] [--coverage]` —
  selected Features
- `deno task cov:files <feature>... [--only <part>]` — scoped coverage probe
  over selected Features, direct tests, or both
- `deno task specs:check` — parse every Feature and validate the authored
  profile and the stable catalog
- `deno task specs:evidence` — the cases with declared screenshot captures
- `deno task guide:check` — compare the guide video baselines with the latest
  evidence. See [Guide videos](guide-videos.md)

The full list, with what each writes where, is in
[AGENTS.md](../AGENTS.md#scripts).

## Black-box tests

A black-box test knows the app only through its addresses, its pages, and its
forms. It lives in a domain folder under `test/blackbox/` (for example
`test/blackbox/stock/` or `test/blackbox/contracts/`) with a short file name
that does not repeat its folder name. The shared harness modules stay at the
root of `test/blackbox/`, and every test uses the driver in
`test/blackbox/driver.ts`. It imports no `src/` module except a module that
carries the `// effects: pure` line. Two modules are free for every test: the
request handler (`#routes`) and the message catalog (`#i18n`).

### The driver

- `createApp(inProcess)` makes a visitor with no cookies. `createApp(overHttp(origin))`
  sends the same requests to a running app.
- `app.get(path)` returns the status, the HTML, and the redirect address. The
  driver never follows a redirect.
- `app.submit(path, fields, form)` opens `path`, reads the form that the page
  offers, replaces the named fields, and sends the form as a browser sends it.
  The hidden fields and the token come from the page.
- `app.logIn()` logs the owner in through the login form.
- `app.cookieHeader()` returns the cookies. Pass them to `createApp` to replay
  an old session.
- `app.target` is the target that the visitor sends to. `createApi(target, key)`
  in `test/blackbox/api.ts` is a JSON client for the admin API. It sends the key
  with every request and reads each answer as JSON.
- `test/blackbox/seed.ts` sets up a shop through the admin API, as another
  system does. `openApi(app)` makes a key on the keys page for the logged-in
  owner and keeps the one copy that the page shows. `addListing` and
  `addBooking` create records and give back their numbers. A seed helper
  validates the answer with a valibot schema and fails with the text that the
  API sent. Add a helper there when a second test needs one.
- Do not write to the database to set up a test. If the API cannot make the
  state that a test needs, that is a finding about the API. Raise it.

### What to assert

Assert what a visitor can see: a page, a redirect, a refusal, a download, a
sent message. Do not read a table. "The session row is gone" is a claim about
storage. "The old cookie no longer opens the admin" is the claim that matters.
Prove the premise too: show that the cookie worked before the logout.

### The ratchet

`deno task check:test-internals` counts the `src/` modules that each test file
imports and that are not pure. Type-only imports are free. The registry at
`scripts/check-test-internals/registry.json` records one count for each file.

- A count can fall but never rise. Run `deno task check:test-internals --update`
  after a fall.
- A file that the registry does not hold starts at zero.
- A split or a move can carry the count that the same branch frees in other
  files. The check compares the registry with the merge base on `origin/main`.
- The fixture layer (`test/test-utils`, `test/specs`) counts too, so the
  imports cannot move into a helper.
- To make a module free, add the line `// effects: pure` to it. `deno task
  check:effects` proves that the module reaches no database, network, or clock.

### Deleting a test

A deleted test changes no `src/` file, so the gate mutates the `src/` file that
the test mirrored. Black-box tests run in the integration stage after the direct
tests, and Cucumber Features under `specs/` run in the spec stage after that.
The runner baselines Cucumber Features on demand when a mutant survives the
earlier stages. A source can stand on black-box tests or Cucumber Features
alone. Every mutant must still die. Coverage alone does not show that a test is
safe to delete. A unit test of a pure parser can kill mutants that no page test
reaches.

### Where the requests go

The default is a fresh database for each test, and it costs about 6 ms. A test
must not assume that the site is empty or that it owns the clock. This keeps
the door open to run many tests against one running instance. Do that only for
tests that create their own uniquely named data and never change a setting for
the whole site.

## Migrating a test to a story

A migration is a **replacement**, and the risk is always the same: the story
reads better than the test it replaced while quietly proving less. This
happened repeatedly, so it is a required step, not advice.

**Before you delete the old test, list every claim it made, and tick each one
off against the new story.** Write the list somewhere you can check — the pull
request description is a good place, because a reviewer can then check it too. A
claim is anything the old test asserted: a status code, a count, a rendered
figure, a stored row, a ledger balance, a log entry, an absence.

**Build that list from the diff, never from the new file.** Read the old test as
it stood on the base branch. Enumerate its assertions one by one. This is the
step that people skip. A finished story feels like a check of the work, but it
is not one. A good story reads as though it covers everything, so it never says
what is missing. Only the old file says that.

```bash
git fetch origin main
base=$(git merge-base origin/main HEAD)      # where this branch left main

# the files to audit: every one the base holds
git diff --name-only --no-renames --diff-filter=a "$base" HEAD

file=test/features/admin/settings-email.test.ts   # one name from that list

git diff "$base" HEAD -- "$file"             # every removed line
git show "$base:$file"                       # the old file whole
git diff "$base" HEAD -- "$file" | grep '^-' | grep -E 'expect|assert'
```

Change the `file=` line and run the block as it stands. Both names are quoted,
because a bare `<file>` placeholder is redirection to a shell, not a hole to
fill in.

Name the merge base once and read every command from it. If you read from
`origin/main` instead, the command takes main's tip. A branch that started
before the newest main commits then compares two different bases. An upstream
change reads as a claim that this branch lost, or hides one that it did.

The last command finds most claims, not all of them. A helper such as
`testRequiresAuth` carries a claim with neither word on the line, so the
unfiltered diff above it stays the authority.

Do this for **every** file in that list, not only the ones that you deleted
outright. A file that you rewrote in place hides its losses the same way, and
the rewrites are where the real losses occurred.

The list holds the files that the base holds. It leaves out the files that the
change adds, for two reasons. A new file carries no earlier claims. And
`git show "$base:$file"` exits 128 for a path that the base does not hold, which
stops the audit before the later files. `--no-renames` keeps a file that moved,
under the name it had at the base.

Each claim ends up in exactly one of three places, and you must be able to say
which:

1. **In the story**, as a plain-language `Then` with the exact assertion behind
   it in the step. Most claims land here.
2. **In a direct test you keep or write**, when the claim is technical — a
   status code, a stored shape, a query budget, a branch a story can never be
   the only cover of.
3. **Deliberately dropped**, because the claim was about the old test's own
   scaffolding rather than the product. Say so out loud, and do not let it
   vanish silently.

Claims that went missing in real migrations here, to show the shape of the
problem:

- the double-entry conservation check (`sumOfAllBalances()`) after each money
  action,
- the premise itself — that three £50 sales counted £150 _before_ the refund
  ran, without which the closing figure proves nothing,
- that the customer actually got their money back, as opposed to the charge
  merely being undone in the books,
- the ordinary "duration changed" history entry, when only the exceptional
  overflow warning was carried across,
- that a booking still exists, as opposed to merely having no refund against it,
- that a race was settled by capacity rather than by one request failing
  outright,
- the exact reason a refusal was given, where only its absence was checked.

One batch (PR #2154) lost three more claims **after** this checklist existed.
The author built that list from the new files instead of the old ones. A
reviewer found each loss, not the checklist:

- the stored contact record's last subject, so a text filed under the wrong
  words still passed,
- the journey that takes the public site back down again, which left only the
  journey that puts it up,
- six markup claims out of one rewritten template test, among them the only link
  out of a warning that tells the owner to change a setting.

The second and third losses are the instructive ones. Nobody deleted either
file. The author rewrote both, both read well afterwards, and both lost claims
that nothing else covered. The diff takes a minute to read, and it names all
three.

Then finish the job:

- Delete the old test in the same change. Two paths for one behaviour must not
  merge.
- Run the whole gate **after** the last edit, including
  `deno task test:coverage`. Every file in the enforced coverage scope must
  keep 100% line and branch coverage across direct Deno tests and Cucumber runs
  (see
  [Coverage rules when you delete tests](#coverage-rules-when-you-delete-tests)).
- Add the story's id to the catalog test and check `deno task specs:check`.

## Pitfalls that keep coming up

These are all real review findings from the migration batches. Each one passed
its scenario at the time.

### Driving the page, not just posting to it

A story that submits a form must send what a visitor can actually send. The test
browser will post anything you hand it, so "it passed" says nothing on its own.
Before submitting, check that:

- every field you are about to send is **rendered on the page**,
- any value chosen from a dropdown is **one of the options offered**,
- the control is **usable** — not `disabled`, and not a hidden input fixed at a
  different value.

`test/specs/support/form-controls.ts` does all of this. Use it rather than
writing a new check. Two traps it exists because of: matching
`<select
name="…">` misses markup that writes `id` first, and looking for
`disabled` anywhere inside a `<select>` wrongly rejects a perfectly normal
disabled placeholder option.

Do not reconstruct form state from database rows. That bypasses the rendering
layer the scenario exists to prove.

### Refusals must prove why they were refused

"No thank-you page" is not "the listing was full". A validation error, a missing
form, a 500, or a redirect to login all produce the same absence. Assert the
**specific reason** the site gives — ideally by importing the production message
builder rather than copying its wording. The same applies to an admin action:
assert the flash the operator is shown, not merely that a redirect happened, and
to an unchanged row count, which any failure produces.

Two sharper versions of the same trap:

- **A refusal must leave nothing behind.** Prove the row is absent, not just
  that a later booking still fits. A scenario with a limit of 3 refused a
  2-place booking and then probed with 1 place: when the refused booking leaks a
  row, the probe still passes on the one place left over. Assert the refused
  thing does not exist.
- **Both halves of a race need proving.** When two requests run at once, assert
  the loser was turned away _for want of room_. Counting one winner and one row
  passes just as well when the loser died on a validation error.

### Never build the expectation from the code under test

A `Then` that calls the same production helper that produced the value proves
nothing: change the helper and both sides move together. A download's date
column was checked with `csvDateRange`, the very function that writes it, so
changing its exclusive-end arithmetic keeps the story green. Write the
expected value out in the step from the story's own numbers.

This is not the same as importing a production _constant_ or _message_, which
you must do — a wording or a day-name list is a shared fact, not the calculation
under test.

### Cucumber mechanics that bite

These cost hours each, and none of them fail in a way that names the cause.

- **A step function's parameter count must match its expression's.** Cucumber
  binds arguments by position against the parameters in the step text, so a
  shared implementation with an optional trailing parameter (`(a, b?) => …`)
  reports the wrong arity and silently mis-binds — the symptom was a page
  request with no listing resolved, several steps later. If two steps take
  different numbers of parameters, give them **separate step functions** over a
  shared plain helper. Curry the helper, never the step's signature.
- **Plurals belong in the pattern, not in a second step.** `{int} days long`
  does not match "1 day long". Write `{int} day(s) long`, which matches both.
  Note the `(s)` is pattern syntax — never write it in a Scenario's own text.
- **Two definitions matching one step text is an Ambiguous error**, and a
  generic `{word}` step will collide with the literal ones already registered.
  Before adding a generic step, grep for the literals it can swallow. Merge
  them only when their assertions are genuinely the same. If a literal asserts
  _more_ (a conservation check, an extra surface), keep it and word the new step
  differently.

### The clock and the calendar

A scenario that computes days from "today" on each call can straddle midnight
and set up against one day while asserting against the next. Fix the scenario's
first day **once** per World and derive every other day from it.

### Do not trust a position in a list

`getAttendeesRaw` (a `#test-utils` helper) returns rows newest-first. Taking
"the newest" with `.at(-1)` quietly picked the _oldest_ booking and passed for
weeks, because the scenario that read it happened to have one booking at that
point. Identify a row by something meaningful — the highest id, a name, a
token — not by where it sits.

### Fixtures fail loudly

A `!` on a missing fixture entry surfaces as `undefined` somewhere unrelated,
usually inside a later query. Check what you were given and throw with context:
`Expected three people to have paid, found 2`.

A default that happens to equal the value the scenario asserts is worse than no
default: the setup can stop reading the feature's own number and the story stays
green. Use `requiredWorldValue`.

### Coverage rules when you delete tests

The coverage gate measures `src/`, `cli/`, `scripts/`, `test/blackbox/`,
`test/specs/support/`, and `test/test-utils/` (apart from
`test/test-utils/test-state.ts`). Both direct Deno tests and Cucumber runs
count toward it, so a Cucumber story can cover production lines and branches
and every helper under `test/specs/support/` stays held to 100% line and
branch coverage.

- **Deleting a test can still orphan an unused helper.** If a shared helper
  under `test/test-utils/` or `test/specs/support/` leaves uncovered lines or
  branches after a deletion, delete the dead helper or cover it.

**A green coverage number does not mean that the contract survived.** Coverage
counts lines, and a technical contract is usually about _conditions_, not
lines. A direct test of two simultaneous multi-day bookings moved into a story,
and coverage stayed at 100% because other tests walked the same lines. Nothing
directly exercised the dated range-capacity check under a race any more. When
you delete a test about concurrency, a query budget, an exact stored shape, or
an ordering guarantee, keep a direct test for it _and_ write the story. State in
a comment which story it sits beside, so nobody deletes it again as a
duplicate.

### Say what the product actually does

Plain language must still be true. "The organiser hands the money back"
described a choice that returns nothing to the customer's card — it records
credit owed to them. A reader learns the opposite of the truth. When
naming a money decision, a status, or an outcome, check what the code does
before you name it.

**The Feature's own prose is a claim.** The narrative under `Feature:` and the
paragraph under each `Rule:` are published in the story catalog as statements
about the product, and _nothing executes them_. A Feature description promising
that "the room they take up is still counted" survived after the scenario that
tested it was removed — so the catalog published a guarantee the product does
not give, with every scenario passing. Describe only what the Rules below
actually exercise. When you remove a scenario, re-read the prose above it.

**When the story fails because the product does not do that, do not soften the
story.** This is the most valuable thing a migration finds, and the temptation
is to reword the `Then` until it goes green. Instead: delete the scenario, leave
the original test where it is, and write the question up in a GitHub issue with
what you expected, what the product does, and the ways to settle it. Say
it in the pull request too. A scenario weakened to match behaviour nobody chose
is worse than no scenario — it makes the accident look intended.
