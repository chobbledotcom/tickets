import type { TlaRecord } from "#scripts/verify-models/data.ts";
import type { VERIFICATION_MODULES } from "#scripts/verify-models/registry.ts";
import type { CheckPhase } from "#scripts/verify-models/spec.ts";
import { PENDING_NOTIFICATION } from "#shared/attendees/notification-flags.ts";

type Meanings = readonly (readonly [TlaRecord[string], string])[];
type Fields = Readonly<Record<string, readonly [string, Meanings?]>>;
type ModelName = Extract<
  (typeof VERIFICATION_MODULES)[number],
  { kind: "model" }
>["module"];

/* jscpd:ignore-start -- static data, not code */
const checks: Meanings = [
  [true, "pass"],
  [false, "fail"],
];
const stages: Meanings = [
  ["ready", "ready"],
  ["active", "active"],
  ["replaced", "replaced"],
  ["done", "done"],
];
const flags: Meanings = [
  [PENDING_NOTIFICATION.none, "clear (0)"],
  [PENDING_NOTIFICATION.online, "online (1, red)"],
  [PENDING_NOTIFICATION.admin, "admin (2, orange)"],
];
const leases: Meanings = [
  ["none", "unclaimed"],
  ["w1", "with the first recovery"],
  ["w2", "with the second recovery"],
  ["sent", "sent"],
];
const statuses: Meanings = [
  ["active", "active"],
  ["canceled", "cancelled"],
  ["incomplete", "incomplete"],
  ["incomplete_expired", "incomplete expired"],
  ["past_due", "past due"],
  ["paused", "paused"],
  ["trialing", "on trial"],
  ["unpaid", "unpaid"],
];
const models: Readonly<Record<string, Fields>> = {
  NotificationFlagLease: {
    email: ["Stored email flag", flags],
    emailLease: ["Email lease", leases],
    webhooks: ["Stored webhook flag", flags],
    webhooksLease: ["Webhook lease", leases],
  },
  SealedOrder: {
    age: ["Age on the cleanup clock (milliseconds)"],
    bookings: ["Places ever granted"],
    bundle: [
      "Bundle",
      [
        ["order", "the order"],
        ["receipt", "a receipt"],
        ["gone", "a lost bundle"],
      ],
    ],
    ledger: [
      "Ledger",
      [
        ["unrecorded", "an empty ledger"],
        ["booked", "a live ticket"],
        ["orphaned", "an ownerless payment"],
      ],
    ],
    provider: [
      "Cleanup clock",
      [
        ["stripe", "Stripe"],
        ["square", "Square"],
      ],
    ],
    refunds: ["Refund requests"],
    row: [
      "Payment row",
      [
        ["none", "no row"],
        ["reserved", "a reservation"],
        ["finalized", "a final row"],
        ["failed", "a failed row"],
        ["refund_pending", "a refund claim"],
      ],
    ],
    safe: ["Order checks that the model records", checks],
  },
  SubscriptionLifecycle: {
    movesSafe: ["Subscription checks that the model records", checks],
    paid: ["Paid renewals at Stripe"],
    provider: ["Stripe status", statuses],
    recorded: ["Recorded renewals in the ledger"],
    stored: ["Booking status", statuses],
  },
  TwoWorkers: {
    expired: [
      "Lease",
      [
        [false, "current"],
        [true, "expired"],
      ],
    ],
    owner: [
      "Owner",
      [
        ["none", "nobody"],
        ["w1", "the first run"],
        ["w2", "the second run"],
      ],
    ],
    staleRelease: [
      "Stale release mark",
      [
        [false, "off"],
        [true, "on"],
      ],
    ],
    w1: ["First run", stages],
    w2: ["Second run", stages],
  },
} satisfies Record<ModelName, Fields>;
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
