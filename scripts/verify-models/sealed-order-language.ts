import {
  type Bound,
  phrase,
  section,
  vocabularyFor,
  wording,
} from "./language.ts";

/* jscpd:ignore-start -- static data, not code */
const bundle = {
  "a lost bundle": "gone",
  "a receipt": "receipt",
  "the order": "order",
} as const;
const ledger = {
  "a live ticket": "booked",
  "an empty ledger": "unrecorded",
  "an ownerless payment": "orphaned",
} as const;
const row = {
  "a failed row": "failed",
  "a final row": "finalized",
  "a refund claim": "refund_pending",
  "a reservation": "reserved",
  "no row": "none",
} as const;
const status = {
  absent: "none",
  failed: "failed",
  final: "finalized",
  reserved: "reserved",
} as const;
const answer = {
  booked: "booked",
  held: "held",
  settled: "settled",
  unreadable: "unreadable",
} as const;
const refundAnswer = { retry: "retry", settled: "settled" } as const;
const count = { one: 1, two: 2, zero: 0 } as const;
const places = { "one place": 1, "two places": 2, "zero places": 0 } as const;
const change = {
  "one extra place": 1,
  "two extra places": 2,
  "zero extra places": 0,
} as const;
const claims = { "one held claim": 1, "zero held claims": 0 } as const;
const cash = { "0": 0, "600": 600, "900": 900 } as const;
const attempt = { four: 4, one: 1, three: 3, two: 2 } as const;
const provider = { Square: "square", Stripe: "stripe" } as const;
const alarm = { "an alarm": true, "no alarm": false } as const;
const preserved = {
  "a different ticket": false,
  "the same ticket": true,
} as const;
const removal = {
  "bundle removal": "removed",
  "failure removal": "removedFailure",
} as const;
const comparison = {
  after: "later",
  at: "equal",
  "at or before": "through",
} as const;
const relation = { is: "equal", "is not": "different" } as const;
const result = {
  "the observed result": {
    bundle: "bundleAfter",
    ledger: "ledgerAfter",
    refunds: "refundsAfter",
    row: "rowAfter",
  },
  "the observed source": {
    bundle: "bundle",
    ledger: "ledgerBefore",
    refunds: "refundsBefore",
    row: "rowBefore",
  },
} as const;
/* jscpd:ignore-end */

const placeTotal = wording({ ledger, places });
const rowPair = wording({ first: row, second: row });
const replaceRow = phrase("Replace {before} with {after}", {
  after: row,
  before: row,
});
const unresolved = phrase("Require {row} and {ledger}", { ledger, row });
const noChange = phrase("Require no change", {});
const ticket = { change, preserved };
const replies = { answer, row };
const outcome = { ...replies, change, ledger };
const refund = { answer: refundAnswer, claims, row };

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
    complete: phrase("Require a delivery for each compatible combination", {}),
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
      "Cover both stale and current holds but permit stale only for {row}",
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

const delivery = {
  deliver: section("Action", "Deliver a payment message", {
    add: phrase(
      "Add the observed change in places and the observed refund requests to their totals",
      {},
    ),
    check: phrase("Keep all earlier checks and check the delivery", {}),
    match: phrase(
      "Choose any delivery for the current bundle, ledger and row",
      {},
    ),
    take: phrase("Take the bundle, ledger and row from {result}", { result }),
  }),
  delivery: section("Invariant", "Every delivery", {
    always: phrase(
      "Require {link}, {other} entries outside the sale and {refunds} refund requests",
      {
        link: {
          "a correct ticket link": true,
          "an incorrect ticket link": false,
        },
        other: count,
        refunds: count,
      },
    ),
    hold: phrase("A live hold means {row} that is {age}", {
      age: { current: false, stale: true },
      row,
    }),
    missing: phrase("For {bundle} check the missing order reply", { bundle }),
    present: phrase("Otherwise require {alarm}", { alarm }),
    unchanged: phrase(
      "No change means the same bundle, ledger and row with {preserved} and {change}",
      ticket,
    ),
    whole: phrase(
      "For {bundle} check the whole order reply and for the rest check the receipt reply",
      { bundle },
    ),
  }),
  missing: section("Invariant", "Missing order reply", {
    alarm: phrase("Require an alarm exactly for the answer {answer}", {
      answer,
    }),
    open: phrase(
      "Otherwise expect {held} for a live hold and {lost} for the rest",
      { held: answer, lost: answer },
    ),
    settled: phrase(
      "If the ledger {relation} {ledger} or the row is {status} expect {answer}",
      { answer, ledger, relation, status },
    ),
    unchanged: noChange,
  }),
  receipt: section("Invariant", "Receipt reply", {
    final: phrase("For {row} expect {answer}", replies),
    rest: phrase("For other receipt rows expect {answer}", { answer }),
    unchanged: noChange,
  }),
  whole: section("Invariant", "Whole order reply", {
    after: phrase("Otherwise require {bundle}", { bundle }),
    fresh: phrase(
      "A new sale needs {ledger} and a row that {relation} {status}",
      { ledger, relation, status },
    ),
    held: phrase("For a live hold expect {answer} and no change", { answer }),
    live: phrase("On replay with {ledger} expect {answer} and {row}", {
      ...replies,
      ledger,
    }),
    replay: phrase(
      "For a replay keep the ledger with {preserved} and {change}",
      ticket,
    ),
    rest: phrase("On any other replay expect {answer} and {row}", replies),
    sale: phrase(
      "For a new sale expect {answer}, {ledger}, {row} and {change}",
      outcome,
    ),
  }),
};

const refunds = {
  process: section("Action", "Process a refund attempt", {
    after: phrase(
      "With {count} payment entries set {empty} and otherwise set {paid}",
      { count, empty: ledger, paid: ledger },
    ),
    before: phrase(
      "With {count} prior requests require {empty} and otherwise require {paid}",
      { count, empty: ledger, paid: ledger },
    ),
    check: phrase("Keep all earlier checks and check the refund", {}),
    clock: phrase("Require the {provider} clock", { provider }),
    match: phrase(
      "Choose any attempt for this age, bundle, refund count and row",
      {},
    ),
    take: phrase("Take the bundle, refund count and row from {result}", {
      result,
    }),
  }),
  refund: section("Invariant", "Every refund attempt", {
    always: phrase(
      "Require {alarm}, the same bundle, {places} and {plans} plan",
      { alarm, places, plans: count },
    ),
    blocked: phrase(
      "On refusal require {count} payment entries, refund entries and requests each",
      { count },
    ),
    completed: phrase(
      "On completion or replay require {count} payment entry, refund entry and request each",
      { count },
    ),
    held: phrase(
      "On refusal return {cash} pence both at the provider and in the ledger",
      { cash },
    ),
    reference: phrase(
      "Require the original payment reference unless cancellation {result}",
      {
        result: { failed: true, succeeded: false },
      },
    ),
    refused: phrase(
      "On cancellation refusal expect {answer}, {row} and {claims}",
      refund,
    ),
    returned: phrase(
      "On completion or replay return {cash} pence both at the provider and in the ledger",
      { cash },
    ),
    settled: phrase("Otherwise expect {answer}, {row} and {claims}", refund),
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
    ages: phrase("The age must be a sample from the selected clock", {}),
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
    states: phrase(
      "The bundle, payment row and ledger use their declared states",
      {},
    ),
  }),
  start: section("Initially", "Before the first message", {
    age: phrase("Start on each clock at {age} milliseconds", { age: count }),
    evidence: phrase(
      "Record whether all required observations exist and the receipt writers obey their limits",
      {},
    ),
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
  ...delivery,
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
  ...refunds,
  book: section("Action", "Complete a sale", {
    grant: phrase("Add {places} and record {ledger} and {row}", {
      ledger,
      places,
      row,
    }),
    unresolved,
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

export const sealedOrderLanguage = vocabularyFor(vocabulary);
