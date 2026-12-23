import { assert } from "@std/assert";
import {
  type Bound,
  distinct,
  phrase,
  section,
  vocabularyFor,
  wording,
} from "#scripts/verify-models/compiler/language.ts";
import {
  bundle,
  count,
  ledger,
  orderReplies,
  places,
  provider,
  row,
  status,
} from "./reply-language.ts";

/* jscpd:ignore-start -- static data, not code */
const attempt = { four: 4, one: 1, three: 3, two: 2 } as const;
const removal = {
  "bundle removal": "removed",
  "failure removal": "removedFailure",
} as const;
const comparison = {
  after: "later",
  at: "equal",
  "at or before": "through",
} as const;
/* jscpd:ignore-end */

const placeTotal = wording({ ledger, places });
const rowPair = wording({ first: row, second: row });
const replaceRow = phrase("Replace {before} with {after}", {
  after: row,
  before: row,
});
const unresolved = phrase("Require {row} and {ledger}", { ledger, row });

const observations = {
  attempts: section("Initially", "Required refund attempts", {
    before: phrase("Before the last attempt require {count} prior requests", {
      count,
    }),
    between: phrase("Between those attempts require {row}", { row }),
    clock: phrase(
      "Match each attempt to a {provider} sample at its age and require removal for {bundle}",
      { bundle, provider },
    ),
    first: phrase("On attempt {attempt} require {bundle} and {row}", {
      attempt,
      bundle,
      row,
    }),
    last: phrase(
      "On attempt {attempt} require {row} and {count} prior request",
      { attempt, count, row },
    ),
    later: phrase("On later attempts require {bundle}", { bundle }),
    passes: phrase("Cover attempts {range}", {
      range: {
        "one to four": [1, 2, 3, 4],
        "one to three": [1, 2, 3],
      } as const,
    }),
    refusal: phrase("Require cancellation refusal through attempt {attempt}", {
      attempt,
    }),
  }),
  deliveries: section("Initially", "Required deliveries", {
    bundles: phrase("Cover {first}, {second} and {third}", {
      first: bundle,
      second: bundle,
      third: bundle,
    }),
    complete: "Require a current delivery for each compatible combination",
    ledgers: phrase("Cover {first}, {second} and {third}", {
      first: ledger,
      second: ledger,
      third: ledger,
    }),
    rows: phrase("Cover {first}, {second}, {third} and {fourth}", {
      first: row,
      fourth: row,
      second: row,
      third: row,
    }),
    stale: phrase(
      "Also require a stale delivery for {row} in each compatible combination",
      { row },
    ),
  }),
  samples: section("Initially", "Required cleanup samples", {
    cutoff: phrase("Require the failure cutoff and removal {delay} later", {
      delay: { "one millisecond": 1, "two milliseconds": 2 },
    }),
    first: phrase("For each clock require age {age} and the retry deadline", {
      age: count,
    }),
    removed: phrase("Require a sample that shows {removal}", { removal }),
  }),
  writers: section("Initially", "Receipt writers", {
    rejected: phrase(
      "Rejection writes only for declared rows other than {row}",
      { row },
    ),
    required: rowPair("Rejection must cover {first} and {second}"),
    settled: rowPair(
      "Settlement writes a receipt for exactly {first} and {second}",
    ),
  }),
};

const vocabulary = {
  compatible: section("Invariant", "Compatible records", {
    failed: phrase("For {row} exclude {ledger}", { ledger, row }),
    final: phrase("For {row} require {ledger}", { ledger, row }),
    pending: phrase("With {row} require {ledger}", { ledger, row }),
    receipt: phrase("With {bundle} exclude {first} and {second}", {
      bundle,
      first: row,
      second: row,
    }),
  }),
  domain: section("Domain", "One checkout", {
    ages: "The age must be a sample from the selected clock",
    counts: phrase(
      "Places ever granted and refund requests can each be {range}",
      {
        range: { "zero or one": [0, 1], "zero to two": [0, 1, 2] } as const,
      },
    ),
    cutoff: phrase("The failure cutoff is {days} days", {
      days: { "90": 90, "91": 91 },
    }),
    providers: phrase("The cleanup clocks are {clocks}", {
      clocks: {
        "Square only": ["square"],
        "Stripe and Square": ["stripe", "square"],
        "Stripe only": ["stripe"],
      } as const,
    }),
    states: "The bundle, payment row and ledger use their declared states",
  }),
  start: section("Initially", "Before the first message", {
    age: phrase("Start on each clock at {age} milliseconds", { age: count }),
    evidence:
      "Record whether all required observations exist and the receipt writers obey their limits",
    money: phrase(
      "Start with {ledger}, {places} and {refunds} refund requests",
      { ledger, places, refunds: count },
    ),
    records: phrase("Start with {bundle} and {row}", { bundle, row }),
  }),
  ...observations,
  delete: section("Action", "Delete the attendee", {
    keep: phrase(
      "Keep {row} as {status} and replace any other row with {rest}",
      { rest: row, row, status },
    ),
    remove: phrase("Replace {before} with {after}", {
      after: ledger,
      before: ledger,
    }),
  }),
  history: section("Invariant", "The checkout history", {
    empty: placeTotal("For {ledger} require {places} ever granted"),
    live: placeTotal("With {ledger} require {places} ever granted"),
    lost: phrase(
      "For {bundle} the age must be {comparison} every deadline on its clock",
      { bundle, comparison },
    ),
    paid: phrase(
      "After {count} refund request require {ledger} and {places} ever granted",
      { count, ledger, places },
    ),
    verdict: phrase("All checks must {result}", {
      result: { fail: false, pass: true },
    }),
  }),
  time: section("Action", "Advance time", {
    tick: phrase(
      "Move to a sample {comparison} the current age on the same clock",
      { comparison },
    ),
  }),
  ...orderReplies,
  book: section("Action", "Complete a sale", {
    grant: phrase("Add {places} and record {ledger} and {row}", {
      ledger,
      places,
      row,
    }),
    unresolved,
  }),
  failure: section("Action", "Prune the failure", {
    check: phrase(
      "Keep all earlier checks and require an age {comparison} the failure cutoff",
      { comparison },
    ),
    leave: phrase("Leave {row}", { row }),
    sample: phrase("Require {row} and {removal} at this age on this clock", {
      removal,
      row,
    }),
  }),
  keep: section("Action", "Keep a receipt", {
    empty: phrase("With {row} require {ledger}", { ledger, row }),
    permitted: phrase(
      "Require {bundle} and a receipt write for this row by either writer",
      { bundle },
    ),
    replace: phrase("Replace the bundle with {bundle}", { bundle }),
  }),
  lose: section("Action", "Lose the booking row", { replace: replaceRow }),
  prune: section("Action", "Prune the bundle", {
    exists: phrase("Require a bundle other than {bundle}", { bundle }),
    leave: phrase("Leave {bundle}", { bundle }),
    sample: phrase("Require {removal} at this age on this clock", {
      removal,
    }),
  }),
  refuse: section("Action", "Refuse a sale", {
    fail: phrase("Record {row}", { row }),
    unresolved,
  }),
  release: section("Action", "Release the reservation", {
    replace: replaceRow,
  }),
  reserve: section("Action", "Reserve the checkout", {
    take: phrase("Reserve {bundle} with {row} as {status}", {
      bundle,
      row,
      status,
    }),
  }),
};

export type OrderPolicy = Bound<typeof vocabulary>;

/** The first and last attempts give meaning to “later” and “between”. */
const checkAttempts = ({
  passes,
  first,
  last,
  refusal,
}: OrderPolicy["attempts"]) => {
  const range: readonly number[] = passes.range;
  assert(
    first.attempt === range[0],
    "The first refund attempt must start the range.",
  );
  assert(
    last.attempt === range.at(-1),
    "The last refund attempt must end the range.",
  );
  assert(
    range.includes(refusal.attempt),
    "Cancellation refusal must end within the refund attempts.",
  );
};

/** A repeated value in a set can silently remove an obligation. */
export const bindSealedOrder = vocabularyFor(vocabulary, (rules) => {
  const { bundles, rows, ledgers, stale } = rules.deliveries;
  const requiredRows = Object.values(rows);
  distinct("Delivery bundles", Object.values(bundles));
  distinct("Delivery rows", requiredRows);
  distinct("Delivery ledgers", Object.values(ledgers));
  assert(
    requiredRows.includes(stale.row),
    "A stale delivery must name a required row.",
  );
  const { receipt } = rules.compatible;
  distinct("Receipt exclusions", [receipt.first, receipt.second]);
  const { settled, rejected, required } = rules.writers;
  distinct("Settlement rows", Object.values(settled));
  distinct("Rejection rows", [required.first, required.second, rejected.row]);
  distinct("Delivery reply bundles", [
    rules.delivery.missing.bundle,
    rules.delivery.whole.bundle,
  ]);
  checkAttempts(rules.attempts);
});
