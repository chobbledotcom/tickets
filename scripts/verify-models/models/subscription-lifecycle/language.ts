import { assert } from "@std/assert";
import {
  type Bound,
  distinct,
  phrase,
  section,
  vocabularyFor,
} from "#scripts/verify-models/compiler/language.ts";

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
const commands = {
  "a scheduled check": "check",
  "an owner cancellation": "cancel",
} as const;
const replies = {
  "a full reply": "answers",
  "a subscription refusal": "subscription-refused",
  "an invoice refusal": "invoices-refused",
} as const;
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
  check: "A scheduled check returns normally",
  commit: phrase(
    "On a full reply to a live booking store the new Stripe status and the {total} count",
    { total: renewals },
  ),
  end: phrase(
    "A successful cancellation of a live Stripe subscription sets its status to {status}",
    { status: statuses },
  ),
  ended: report("For an ended booking"),
  inactive: phrase(
    "For an ended booking {cancel} request cancellation and {read} read the status",
    { cancel: calls, read: calls },
  ),
  inputs:
    "Choose any observed command and reply for the current statuses and renewal counts",
  invoices: phrase(
    "Read invoices {accepted} if a live booking gets a subscription reply and {other} otherwise",
    { accepted: calls, other: calls },
  ),
  observed:
    "Apply the observed Stripe status, booking status and ledger count even on refusal",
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
    commands: phrase("The commands are {first} and {second}", {
      first: commands,
      second: commands,
    }),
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
    replies: phrase("The replies are {first}, {second} and {third}", {
      first: replies,
      second: replies,
      third: replies,
    }),
  }),
  final: section("Invariant", "Never lose a final payment", {
    guard: phrase("When the booking {state}", {
      state: { "has ended": "ended", "is live": "live" },
    }),
    paid: compareCounts,
    status: "The booking status must match the Stripe status",
  }),
  history: section("Invariant", "Keep every failure", {
    evidence:
      "A later success must not hide a missing observation, a result for the wrong booking or a broken command rule",
  }),
  money: section("Invariant", "Never invent money", { limit: compareCounts }),
  provider: section("Action", "Stripe changes the subscription", {
    frame: "Leave the booking and ledger alone",
    guard: phrase("When the Stripe status is {group}", { group: groups }),
    next: phrase("Choose {scope} Stripe status", {
      scope: { "a live": "live", "an ended": "ended", any: "all" },
    }),
    payment: phrase("Keep the paid count or raise it to {limit}", {
      limit: { one: 1 },
    }),
  }),
  start: section("Initially", "First checkout", {
    cases:
      "Require one observation for each combination of command, reply, booking status, Stripe status and valid renewal counts",
    counts:
      "Include only counts where the ledger holds no more renewals than Stripe has taken",
    ended: "Require a check that ends a live booking and records a renewal",
    live: "Require a check that changes the booking to a different live status",
    order:
      "Use the declared command and reply order, then alphabetical status codes and ascending renewal counts",
    outcomes:
      "Require all four owner replies with at least one cancellation that records a renewal",
    paid: phrase("Stripe has taken {count} renewals", { count: counts }),
    recorded: phrase("The ledger holds {count} renewals", { count: counts }),
    status: "The booking and Stripe share any one status",
    supported: "The app must support exactly the live and end statuses",
  }),
};

export type SubscriptionRules = Bound<typeof vocabulary>;

/** The status partition is independent of the statuses that production supplies. */
export const bindSubscriptionLifecycle = vocabularyFor(vocabulary, (rules) => {
  const { live, ended, range } = rules.domain;
  const all = [...Object.values(live), ...Object.values(ended)];
  distinct("Subscription statuses", all);
  distinct("Subscription commands", Object.values(rules.domain.commands));
  distinct("Stripe replies", Object.values(rules.domain.replies));
  assert(
    range.first < range.last,
    "The renewal domain needs two distinct counts in order.",
  );
});
