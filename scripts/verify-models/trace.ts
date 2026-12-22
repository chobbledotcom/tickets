import type { TlaRecord } from "#scripts/verify-models/data.ts";
import type { CheckPhase } from "#scripts/verify-models/spec.ts";
import { PENDING_NOTIFICATION } from "#shared/attendees/notification-flags.ts";

type Meanings = readonly (readonly [TlaRecord[string], string])[];
type Fields = Readonly<Record<string, readonly [string, Meanings?]>>;

/* jscpd:ignore-start -- static data, not code */
const checks: Meanings = [
  [true, "pass"],
  [false, "fail"],
];
const stages: Meanings = [
  ["ready", "ready to request the claim"],
  ["active", "active"],
  ["replaced", "displaced, with the old claim"],
  ["done", "finished"],
];
const flags: Meanings = [
  [PENDING_NOTIFICATION.none, "clear (0)"],
  [PENDING_NOTIFICATION.online, "owed for an online booking (1, red)"],
  [PENDING_NOTIFICATION.admin, "owed for a person an admin added (2, orange)"],
];
const leases: Meanings = [
  ["none", "no claim or accepted send"],
  ["w1", "recovery run w1 holds the claim"],
  ["w2", "recovery run w2 holds the claim"],
  ["sent", "send accepted"],
];
const statuses: Meanings = [
  ["active", "active"],
  ["canceled", "cancelled"],
  ["incomplete", "incomplete"],
  ["incomplete_expired", "expired before the first payment"],
  ["past_due", "past due"],
  ["paused", "paused"],
  ["trialing", "on trial"],
  ["unpaid", "unpaid"],
];
const models: Readonly<Record<string, Fields>> = {
  NotificationFlagLease: {
    email: ["Stored email flag", flags],
    emailLease: ["Email in the model", leases],
    webhooks: ["Stored webhook flag", flags],
    webhooksLease: ["Webhook in the model", leases],
  },
  SealedOrder: {
    age: ["Time on the cleanup clock (milliseconds)"],
    bookings: ["Places ever granted"],
    bundle: [
      "Checkout details",
      [
        ["order", "sealed order with buyer details"],
        ["receipt", "receipt without buyer details"],
        ["gone", "no order or receipt"],
      ],
    ],
    ledger: [
      "Payment in the ledger",
      [
        ["unrecorded", "no entry"],
        ["booked", "entry for a live ticket"],
        ["orphaned", "entry without a live ticket"],
      ],
    ],
    provider: [
      "Provider for the cleanup clock",
      [
        ["stripe", "Stripe"],
        ["square", "Square"],
      ],
    ],
    refunds: ["Refund requests to the provider"],
    row: [
      "Temporary payment row",
      [
        ["none", "no row"],
        ["reserved", "hold"],
        ["finalized", "confirmed booking"],
        ["failed", "final result without a booking"],
        ["refund_pending", "failure with an open refund claim"],
      ],
    ],
    safe: ["Order checks that the model records", checks],
  },
  SubscriptionLifecycle: {
    movesSafe: ["Subscription checks that the model records", checks],
    paid: ["Renewals that Stripe marks as paid"],
    provider: ["Subscription status at Stripe", statuses],
    recorded: ["Renewal payments in the ledger"],
    stored: ["Subscription status on the local row", statuses],
  },
  TwoWorkers: {
    expired: ["Claim expired"],
    owner: [
      "Claim on the payment row",
      [
        ["none", "no owner"],
        ["w1", "refund run w1"],
        ["w2", "refund run w2"],
      ],
    ],
    staleRelease: ["The model records a release by a displaced run"],
    w1: ["Refund run w1", stages],
    w2: ["Refund run w2", stages],
  },
};
/* jscpd:ignore-end */

const meaning = (value: TlaRecord[string], names?: Meanings) =>
  names?.find(([known]) => known === value)?.[1] ?? JSON.stringify(value);

/** The checker reports states, not the action or a path to the start of a step. */
export const explainTrace = (
  module: string,
  phase: CheckPhase,
  vars: readonly string[],
  valueAt: (index: number, key: string) => TlaRecord[string],
): string => {
  const fields = Object.hasOwn(models, module) ? models[module] : undefined;
  const heading =
    phase === "initial"
      ? "The initial state violates Safety."
      : "The step starts in an arbitrary safe state. The trace does not show a path from the initial state.\nBefore -> after one step (Safety fails):";
  const lines = vars.map((key) => {
    const [label, names] =
      fields && Object.hasOwn(fields, key)
        ? fields[key]!
        : ([JSON.stringify(key)] as const);
    const before = valueAt(0, key);
    const first = `${label}: ${meaning(before, names)}`;
    if (phase === "initial") return first;
    const after = valueAt(1, key);
    return before === after
      ? `${first} (unchanged)`
      : `${first} -> ${meaning(after, names)}`;
  });
  return `${heading}\n  ${lines.join(fields ? "\n  " : ", ")}`;
};
