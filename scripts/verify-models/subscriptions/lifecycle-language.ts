import { assert } from "@std/assert";
import {
  type Bound,
  bindModel,
  type ModelText,
  phrase,
  section,
} from "#scripts/verify-models/language.ts";

/* jscpd:ignore-start -- static data, not code */
const statuses = {
  active: "active",
  cancelled: "canceled",
  incomplete: "incomplete",
  "incomplete expired": "incomplete_expired",
  "on trial": "trialing",
  "past due": "past_due",
  paused: "paused",
  unpaid: "unpaid",
} as const;
const counts = { one: 1, zero: 0 } as const;
const calls = { never: 0, once: 1 } as const;
const groups = { ended: "ended", live: "live" } as const;
const renewals = { paid: "paid", recorded: "recorded" } as const;
const outcomes = {
  "it already ended": "ended",
  "it did not cancel": "not_cancelled",
  "the booking is behind": "behind",
  "the subscription is cancelled": "cancelled",
} as const;
/* jscpd:ignore-end */

const compareCounts = phrase("Recorded renewals {comparison} paid renewals", {
  comparison: { "must equal": "equal", "must not exceed": "atMost" },
});
const report = (when: string) =>
  phrase(`${when} tell the owner {result}`, { result: outcomes });

const command = section("Action", "The scheduled check or the owner cancels", {
  behind: report("If only the invoice read fails"),
  cancel: phrase(
    "For a live booking ask Stripe to cancel {owner} on an owner request and {check} on a check",
    { check: calls, owner: calls },
  ),
  check: phrase("A scheduled check returns normally", {}),
  commit: phrase(
    "On a full reply to a live booking store the new Stripe status and the {total} count",
    { total: renewals },
  ),
  end: phrase(
    "A successful cancellation of a live Stripe subscription sets its status to {status}",
    { status: statuses },
  ),
  ended: report("For an ended booking"),
  inputs: phrase(
    "Choose any observed command and reply for the current statuses and renewal counts",
    {},
  ),
  invoices: phrase(
    "Read invoices {accepted} if a live booking gets a subscription reply and {other} otherwise",
    { accepted: calls, other: calls },
  ),
  observed: phrase(
    "Apply the observed Stripe status, booking status and ledger count even on refusal",
    {},
  ),
  reads: phrase(
    "For a live booking read the status {count} unless the cancellation just ended it",
    { count: calls },
  ),
  refusal: phrase(
    "Otherwise keep the old booking status and the {total} count",
    { total: renewals },
  ),
  refused: report("If Stripe refuses the subscription request"),
  success: report("On a full reply"),
  unrelated: phrase("Write {count} entries for other bookings", {
    count: counts,
  }),
});

const vocabulary = {
  command,
  domain: section("Domain", "One subscription", {
    ended: phrase("End statuses are {a} and {b}", {
      a: statuses,
      b: statuses,
    }),
    live: phrase("Live statuses are {a}, {b}, {c}, {d}, {e} and {f}", {
      a: statuses,
      b: statuses,
      c: statuses,
      d: statuses,
      e: statuses,
      f: statuses,
    }),
    range: phrase(
      "Stripe and the ledger each count {first} or {last} renewal",
      { first: counts, last: counts },
    ),
  }),
  final: section("Invariant", "Never lose a final payment", {
    guard: phrase("When the booking {state}", {
      state: { "has ended": "ended", "is live": "live" },
    }),
    paid: compareCounts,
    status: phrase("The booking status must match the Stripe status", {}),
  }),
  history: section("Invariant", "Keep every failure", {
    evidence: phrase(
      "A missing observation, wrong position or broken command rule must fail even after a later success",
      {},
    ),
  }),
  money: section("Invariant", "Never invent money", { limit: compareCounts }),
  provider: section("Action", "Stripe changes the subscription", {
    frame: phrase("Leave the booking and ledger alone", {}),
    guard: phrase("When the Stripe status is {group}", { group: groups }),
    next: phrase("Choose {scope} Stripe status", {
      scope: { "a live": "live", "an ended": "ended", any: "all" },
    }),
    payment: phrase("Keep the paid count or raise it to {limit}", {
      limit: { one: 1 },
    }),
  }),
  start: section("Initially", "First checkout", {
    cases: phrase(
      "Require observations for both commands, all three replies and every status and payment pair",
      {},
    ),
    paid: phrase("Stripe has taken {count} renewals", { count: counts }),
    recorded: phrase("The ledger holds {count} renewals", { count: counts }),
    status: phrase("The booking and Stripe share any one status", {}),
  }),
};

export type SubscriptionRules = Bound<typeof vocabulary>;

/** The status partition is independent of the statuses that production supplies. */
export const subscriptionLanguage = (text: ModelText) => {
  const rules = bindModel(text, vocabulary);
  const { live, ended, range } = rules.domain;
  const all = [...Object.values(live), ...Object.values(ended)];
  assert(
    new Set(all).size === all.length,
    "A status occurs twice in the subscription domain.",
  );
  assert(
    range.first < range.last,
    "The renewal domain needs two distinct counts in order.",
  );
  return rules;
};
