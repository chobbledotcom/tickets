import {
  and,
  type Columns,
  type Condition,
  choose,
  eq,
  every,
  facts,
  gt,
  implies,
  inSet,
  lte,
  machine,
  names,
  not,
  select,
  some,
  stillPass,
  values,
} from "#scripts/verify-models/symbolic.ts";
import { MOVE_FIELDS } from "./lifecycle-facts.ts";

/** One monthly plan at 600 with no tax. A scheduled check and an owner
 * cancel can see different Stripe answers. An early local end can hide
 * the final paid renewal. lifecycle-run.ts observes runSubscriptionCheck
 * and cancelOwnerSubscription on one row with at most one renewal.
 * The model assumes serial commands and supplied Stripe replies. */
const subscription = machine({
  movesSafe: "Bool",
  paid: "Int",
  provider: "Str",
  recorded: "Int",
  stored: "Str",
});
const { stored, provider, paid, recorded, movesSafe } = subscription.state;
const moves = facts("Moves", MOVE_FIELDS);
const statuses = names("Statuses");

// Independent of the production status groups. A new status needs a decision.
const live = [
  "active",
  "incomplete",
  "past_due",
  "paused",
  "trialing",
  "unpaid",
];
const ended = ["canceled", "incomplete_expired"];
const allStatuses = values(...live, ...ended);
const liveStatuses = values(...live);
const endedStatuses = values(...ended);

const checkWitness = (result: (m: Columns<typeof MOVE_FIELDS>) => Condition) =>
  some(moves, (m) => and(eq(m.command, "check"), result(m)));

const coverage = (expected: number) =>
  and(
    every(statuses, (status) => inSet(status, allStatuses)),
    every(allStatuses, (status) => inSet(status, statuses)),
    eq(moves.count, expected),
    some(moves, (m) =>
      and(eq(m.outcome, "cancelled"), gt(m.recordedAfter, m.recorded)),
    ),
    every(values("behind", "not_cancelled", "ended"), (result) =>
      some(moves, (m) => eq(m.outcome, result)),
    ),
    checkWitness((m) =>
      and(
        inSet(m.stored, liveStatuses),
        inSet(m.storedAfter, endedStatuses),
        gt(m.recordedAfter, m.recorded),
      ),
    ),
    checkWitness((m) =>
      and(inSet(m.storedAfter, liveStatuses), not(eq(m.storedAfter, m.stored))),
    ),
  );

/** A cancel can succeed at Stripe before the invoice read fails. The row
 * must stay live so the next check can see the last renewal. */
export const commandLaw = (m: Columns<typeof MOVE_FIELDS>) => {
  const active = inSet(stored, liveStatuses);
  const cancel = eq(m.command, "cancel");
  const replied = and(active, not(eq(m.reply, "subscription-refused")));
  const endedNow = and(cancel, replied, inSet(provider, liveStatuses));
  const committed = and(replied, eq(m.reply, "answers"));
  const result = select(committed, "cancelled", "behind");
  const cancelResult = select(
    active,
    select(replied, result, "not_cancelled"),
    "ended",
  );
  return and(
    eq(m.otherLegs, 0),
    eq(m.cancels, select(and(active, cancel), 1, 0)),
    eq(m.reads, select(and(active, not(endedNow)), 1, 0)),
    eq(m.invoiceReads, select(replied, 1, 0)),
    eq(m.providerAfter, select(endedNow, "canceled", provider)),
    eq(m.storedAfter, select(committed, m.providerAfter, stored)),
    eq(m.recordedAfter, select(committed, paid, recorded)),
    eq(m.outcome, select(cancel, cancelResult, "returned")),
  );
};

/** Only the inputs choose the command. Use its observed result even on refusal. */
export const commandStep = moves.indexed((m, index) => {
  const here = and(
    eq(m.stored, stored),
    eq(m.provider, provider),
    eq(m.paid, paid),
    eq(m.recorded, recorded),
  );
  return subscription.step(here, {
    movesSafe: stillPass(movesSafe, and(eq(m.position, index), commandLaw(m))),
    provider: m.providerAfter,
    recorded: m.recordedAfter,
    stored: m.storedAfter,
  });
});

/** Stripe can change a live status and take one renewal independently. */
export const providerStep = choose(statuses, (nextStatus) =>
  choose(values(paid, 1), (nextPaid) =>
    subscription.step(inSet(provider, liveStatuses), {
      paid: nextPaid,
      provider: nextStatus,
    }),
  ),
);

/** An ended row receives no further checks. It must already hold all money. */
export const subscriptionSafety = and(
  inSet(stored, statuses),
  inSet(provider, statuses),
  inSet(paid, values(0, 1)),
  inSet(recorded, values(0, 1)),
  inSet(movesSafe, values(true, false)),
  movesSafe,
  lte(recorded, paid),
  implies(
    inSet(stored, endedStatuses),
    and(eq(provider, stored), eq(recorded, paid)),
  ),
);

export const subscriptionRules = (expected: number) =>
  subscription.rules({
    actions: { CommandStep: commandStep, ProviderStep: providerStep },
    safety: subscriptionSafety,
    start: choose(allStatuses, (status) =>
      subscription.start({
        movesSafe: coverage(expected),
        paid: 0,
        provider: status,
        recorded: 0,
        stored: status,
      }),
    ),
  });
