import {
  phrase,
  section,
  wording,
} from "#scripts/verify-models/compiler/language.ts";

/* jscpd:ignore-start -- static data, not code */
export const bundle = {
  "a lost bundle": "gone",
  "a receipt": "receipt",
  "the order": "order",
} as const;
export const ledger = {
  "a live ticket": "booked",
  "an empty ledger": "unrecorded",
  "an ownerless payment": "orphaned",
} as const;
export const row = {
  "a failed row": "failed",
  "a final row": "finalized",
  "a refund claim": "refund_pending",
  "a reservation": "reserved",
  "no row": "none",
} as const;
export const status = {
  absent: "none",
  failed: "failed",
  final: "finalized",
  reserved: "reserved",
} as const;
export const count = { one: 1, two: 2, zero: 0 } as const;
export const places = {
  "one place": 1,
  "two places": 2,
  "zero places": 0,
} as const;
export const provider = { Square: "square", Stripe: "stripe" } as const;
const answer = {
  booked: "booked",
  held: "held",
  settled: "settled",
  unreadable: "unreadable",
} as const;
const refundAnswer = { retry: "retry", settled: "settled" } as const;
const change = {
  "one extra place": 1,
  "two extra places": 2,
  "zero extra places": 0,
} as const;
const claims = { "one held claim": 1, "zero held claims": 0 } as const;
const plans = {
  "one subscription plan": 1,
  "two subscription plans": 2,
  "zero subscription plans": 0,
} as const;
const cash = { "0": 0, "600": 600, "900": 900 } as const;
const alarm = { "an alarm": true, "no alarm": false } as const;
const preserved = {
  "a different ticket": false,
  "the same ticket": true,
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

const noChange = "Require no change";
const ticket = { change, preserved };
const replies = { answer, row };
const outcome = { ...replies, change, ledger };
const refund = { answer: refundAnswer, claims, row };
const totals = wording({ count });
const amount = wording({ cash });

export const orderReplies = {
  deliver: section("Action", "Deliver a payment message", {
    add: "Add the observed change in places and the new refund requests to their totals",
    check: "Keep all earlier checks and check the delivery",
    match: "Choose any delivery for the current bundle, ledger and row",
    take: phrase("Take the bundle, ledger and row from {result}", { result }),
  }),
  delivery: section("Law", "Every delivery", {
    always: phrase(
      "Require {link}, {other} entries outside the sale and {refunds} new refund requests",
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
  missing: section("Law", "Missing order reply", {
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
  process: section("Action", "Process a refund attempt", {
    after: phrase(
      "With {count} payment entries set {empty} and otherwise set {paid}",
      { count, empty: ledger, paid: ledger },
    ),
    before: phrase(
      "With {count} prior requests require {empty} and otherwise require {paid}",
      { count, empty: ledger, paid: ledger },
    ),
    check: "Keep all earlier checks and check the refund",
    clock: phrase("Require the {provider} clock", { provider }),
    match:
      "Choose any attempt for this age, bundle, refund request total and row",
    take: phrase(
      "Take the bundle, refund request total and row from {result}",
      {
        result,
      },
    ),
  }),
  receipt: section("Law", "Receipt reply", {
    final: phrase("For {row} expect {answer}", replies),
    rest: phrase("For other receipt rows expect {answer}", { answer }),
    unchanged: noChange,
  }),
  refund: section("Law", "Every refund attempt", {
    always: phrase("Require {alarm}, the same bundle, {places} and {plans}", {
      alarm,
      places,
      plans,
    }),
    blocked: totals(
      "On refusal the totals for payment entries, refund entries and refund requests must each be {count}",
    ),
    completed: totals(
      "On completion or replay the totals for payment entries, refund entries and refund requests must each be {count}",
    ),
    held: amount(
      "On refusal require a total refund of {cash} pence in both the provider record and the ledger",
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
    returned: amount(
      "On completion or replay require a total refund of {cash} pence in both the provider record and the ledger",
    ),
    settled: phrase("Otherwise expect {answer}, {row} and {claims}", refund),
  }),
  whole: section("Law", "Whole order reply", {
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
