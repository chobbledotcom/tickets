import { range } from "#fp";
import {
  type Table,
  tlaRecords,
} from "#scripts/verify-models/compiler/data.ts";
import {
  and,
  booleans,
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
  matches,
  matchesInOrder,
  names,
  neq,
  select,
  some,
  stillPass,
  values,
} from "#scripts/verify-models/compiler/symbolic.ts";
import { itemAt } from "#shared/required-value.ts";
import { INPUT_FIELDS, MOVE_FIELDS } from "./facts.ts";
import type { SubscriptionRules } from "./language.ts";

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

const statusSets = ({ domain }: SubscriptionRules) => {
  const live = Object.values(domain.live);
  const ended = Object.values(domain.ended);
  return {
    all: statuses,
    ended: values<string>(...ended),
    expected: values<string>(...live, ...ended),
    live: values<string>(...live),
  };
};
type StatusSets = ReturnType<typeof statusSets>;

/** Decode each slot from the English domains, independently of the command
 * runs. Renewal pairs vary first, then Stripe status, booking status, reply
 * and command. The status codes use alphabetical order. */
const requiredInputs = ({ domain }: SubscriptionRules) => {
  const commands = Object.values(domain.commands);
  const replies = Object.values(domain.replies);
  const codes = [
    ...Object.values(domain.live),
    ...Object.values(domain.ended),
  ].toSorted();
  const counts = Object.values(domain.range);
  const pairs = counts.flatMap((paid) =>
    counts
      .filter((recorded) => recorded <= paid)
      .map((recorded) => ({ paid, recorded })),
  );
  const size =
    commands.length * replies.length * codes.length ** 2 * pairs.length;
  const at = <T>(choices: readonly T[], index: number) =>
    itemAt(choices, index % choices.length, "Missing subscription input.");
  return range(0, size).map((index) => {
    const stripe = Math.floor(index / pairs.length);
    const booking = Math.floor(stripe / codes.length);
    const reply = Math.floor(booking / codes.length);
    return {
      ...at(pairs, index),
      command: at(commands, Math.floor(reply / replies.length)),
      provider: at(codes, stripe),
      reply: at(replies, reply),
      stored: at(codes, booking),
    };
  });
};

const witness = (
  command: "check" | "cancel",
  result: (m: Columns<typeof MOVE_FIELDS>) => Condition,
) => some(moves, (m) => and(eq(m.command, command), result(m)));

const coverage = (
  complete: Condition,
  expected: number,
  {
    expected: allStatuses,
    live: liveStatuses,
    ended: endedStatuses,
  }: StatusSets,
) =>
  and(
    every(statuses, (status) => inSet(status, allStatuses)),
    every(allStatuses, (status) => inSet(status, statuses)),
    eq(moves.count, expected),
    complete,
    witness("cancel", (m) =>
      and(eq(m.outcome, "cancelled"), gt(m.recordedAfter, m.recorded)),
    ),
    every(values("behind", "not_cancelled", "ended"), (result) =>
      witness("cancel", (m) => eq(m.outcome, result)),
    ),
    witness("check", (m) =>
      and(
        inSet(m.stored, liveStatuses),
        inSet(m.storedAfter, endedStatuses),
        gt(m.recordedAfter, m.recorded),
      ),
    ),
    witness("check", (m) =>
      and(inSet(m.storedAfter, liveStatuses), neq(m.storedAfter, m.stored)),
    ),
  );

/** A cancel can succeed at Stripe before the invoice read fails. The row
 * must stay live so the next check can see the last renewal. */
const commandLaw = (
  m: Columns<typeof MOVE_FIELDS>,
  rule: SubscriptionRules["command"],
  groups: StatusSets,
) => {
  const active = inSet(stored, groups.live);
  const cancel = eq(m.command, "cancel");
  const replied = and(active, neq(m.reply, "subscription-refused"));
  const endedNow = and(cancel, replied, inSet(provider, groups.live));
  const committed = and(replied, eq(m.reply, "answers"));
  const result = select(committed, rule.success.result, rule.behind.result);
  const cancelResult = select(
    active,
    select(replied, result, rule.refused.result),
    rule.ended.result,
  );
  return matches(m, {
    cancels: select(
      active,
      select(cancel, rule.cancel.owner, rule.cancel.check),
      rule.inactive.cancel,
    ),
    invoiceReads: select(replied, rule.invoices.accepted, rule.invoices.other),
    otherLegs: rule.unrelated.count,
    outcome: select(cancel, cancelResult, "returned"),
    providerAfter: select(endedNow, rule.end.status, provider),
    reads: select(
      active,
      select(endedNow, 0, rule.reads.count),
      rule.inactive.read,
    ),
    recordedAfter: select(
      committed,
      subscription.state[rule.commit.total],
      subscription.state[rule.refusal.total],
    ),
    storedAfter: select(committed, m.providerAfter, stored),
  });
};

/** Only the inputs choose the command. Use its observed result even on refusal. */
const commandStep = (rules: SubscriptionRules, groups: StatusSets) =>
  moves.indexed((m, index) => {
    const here = matches(m, { paid, provider, recorded, stored });
    return subscription.step(here, {
      movesSafe: stillPass(
        movesSafe,
        and(eq(m.position, index), commandLaw(m, rules.command, groups)),
      ),
      provider: m.providerAfter,
      recorded: m.recordedAfter,
      stored: m.storedAfter,
    });
  });

/** Stripe can change a live status and take one renewal independently. */
const providerStep = (
  { provider: rule }: SubscriptionRules,
  groups: StatusSets,
) =>
  choose(groups[rule.next.scope], (nextStatus) =>
    choose(values(paid, rule.payment.limit), (nextPaid) =>
      subscription.step(inSet(provider, groups[rule.guard.group]), {
        paid: nextPaid,
        provider: nextStatus,
      }),
    ),
  );

const compareRenewals = (rule: SubscriptionRules["money"]["limit"]) =>
  rule.comparison === "atMost" ? lte(recorded, paid) : eq(recorded, paid);

/** An ended row receives no further checks. It must already hold all money. */
const subscriptionSafety = (rules: SubscriptionRules, groups: StatusSets) => {
  const { first, last } = rules.domain.range;
  const renewals = values(first, last);
  return and(
    subscription.domains({
      movesSafe: booleans,
      paid: renewals,
      provider: statuses,
      recorded: renewals,
      stored: statuses,
    }),
    movesSafe,
    compareRenewals(rules.money.limit),
    implies(
      inSet(stored, groups[rules.final.guard.state]),
      and(eq(provider, stored), compareRenewals(rules.final.paid)),
    ),
  );
};

export const subscriptionRules = (
  rules: SubscriptionRules,
  observed: Table<typeof MOVE_FIELDS>,
) => {
  const groups = statusSets(rules);
  const inputs = requiredInputs(rules);
  const required = tlaRecords("RequiredInputs", INPUT_FIELDS, inputs);
  const complete = matchesInOrder(observed, required);
  const model = subscription.rules({
    actions: {
      CommandStep: commandStep(rules, groups),
      ProviderStep: providerStep(rules, groups),
    },
    safety: subscriptionSafety(rules, groups),
    start: choose(groups.expected, (status) =>
      subscription.start({
        movesSafe: coverage(complete, inputs.length, groups),
        paid: rules.start.paid.count,
        provider: status,
        recorded: rules.start.recorded.count,
        stored: status,
      }),
    ),
  });
  return [observed, required, ...model];
};
