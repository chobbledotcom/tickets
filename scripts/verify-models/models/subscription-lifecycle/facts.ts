/** The states that one subscribed row can hold, and the two commands that run
 * against each state. */

import { SubscriptionStatusSchema } from "#features/subscriptions/plan.ts";
import type { TlaFact } from "#scripts/verify-models/compiler/data.ts";

/* jscpd:ignore-start -- a list of strings, not code */
export const INPUT_FIELDS = {
  command: "Str",
  paid: "Int",
  provider: "Str",
  recorded: "Int",
  reply: "Str",
  stored: "Str",
} as const;
export const MOVE_FIELDS = {
  ...INPUT_FIELDS,
  cancels: "Int",
  invoiceReads: "Int",
  otherLegs: "Int",
  outcome: "Str",
  position: "Int",
  providerAfter: "Str",
  reads: "Int",
  recordedAfter: "Int",
  scenario: "Str",
  storedAfter: "Str",
} as const;
/* jscpd:ignore-end */

export type LifecycleFacts = { moves: readonly TlaFact<typeof MOVE_FIELDS>[] };

const LIFECYCLE_COMMANDS = ["check", "cancel"] as const;

/** How Stripe replies: it answers each request, it refuses the subscription
 * requests, or it refuses the paid invoice read. */
const LIFECYCLE_REPLIES = [
  "answers",
  "subscription-refused",
  "invoices-refused",
] as const;

/** Each pair is the renewals that Stripe holds as paid, then the renewals
 * that the ledger holds. */
const LEDGERS = [
  [0, 0],
  [1, 0],
  [1, 1],
] as const;

export type LifecycleCase = {
  command: (typeof LIFECYCLE_COMMANDS)[number];
  paid: number;
  provider: (typeof SubscriptionStatusSchema.options)[number];
  recorded: number;
  reply: (typeof LIFECYCLE_REPLIES)[number];
  stored: (typeof SubscriptionStatusSchema.options)[number];
};

export const lifecycleScenario = (sample: LifecycleCase): string =>
  [
    sample.command,
    sample.reply,
    sample.stored,
    sample.provider,
    sample.paid,
    sample.recorded,
  ].join("/");

type Status = LifecycleCase["stored"];
type State = Pick<LifecycleCase, "paid" | "provider" | "recorded" | "stored">;

const statesWith = (stored: Status, provider: Status): State[] =>
  LEDGERS.map(([paid, recorded]) => ({ paid, provider, recorded, stored }));

const statesStoredAs = (stored: Status): State[] =>
  SubscriptionStatusSchema.options.flatMap((provider) =>
    statesWith(stored, provider),
  );

const repliesTo = (command: LifecycleCase["command"]) =>
  LIFECYCLE_REPLIES.map((reply) => ({ command, reply }));

/** The order of the database runs also sets the booking ids. */
export const lifecycleCases = (): LifecycleCase[] => {
  const states = SubscriptionStatusSchema.options.flatMap(statesStoredAs);
  return LIFECYCLE_COMMANDS.flatMap(repliesTo).flatMap((run) =>
    states.map((state) => ({ ...run, ...state })),
  );
};
