import type { deliveryFields } from "./sealed-order-deliveries.ts";
import type { OrderPolicy } from "./sealed-order-language.ts";
import type { refundFields } from "./sealed-order-replay.ts";
import {
  and,
  type Columns,
  type Condition,
  eq,
  matches,
  neq,
  not,
  or,
  select,
  type Value,
} from "./symbolic.ts";

type Delivery = Columns<typeof deliveryFields>;
type Source = {
  readonly bundle: Value<string>;
  readonly ledger: Value<string>;
  readonly row: Value<string>;
};

const compare = { different: neq, equal: eq };
export const requireFlag = (flag: Condition, expected: boolean) =>
  expected ? flag : not(flag);

const held = (
  f: Delivery,
  row: Value<string>,
  { hold }: OrderPolicy["delivery"],
) => and(eq(row, hold.row), requireFlag(f.stale, hold.age));

const noWrite = (
  f: Delivery,
  { bundle, ledger, row }: Source,
  { unchanged }: OrderPolicy["delivery"],
) =>
  matches(f, {
    bundleAfter: bundle,
    ledgerAfter: ledger,
    preserved: unchanged.preserved,
    rowAfter: row,
    ticketDelta: unchanged.change,
  });

/** A settlement takes priority over a hold even after the bundle disappears. */
const missingAnswer = (f: Delivery, source: Source, rules: OrderPolicy) => {
  const { settled, open, alarm } = rules.missing;
  const recorded = or(
    compare[settled.relation](source.ledger, settled.ledger),
    eq(source.row, settled.status),
  );
  const expected = select(
    recorded,
    settled.answer,
    select(held(f, source.row, rules.delivery), open.held, open.lost),
  );
  return and(
    noWrite(f, source, rules.delivery),
    matches(f, { alarms: eq(expected, alarm.answer), answer: expected }),
  );
};

const wholeOrder = (f: Delivery, source: Source, rules: OrderPolicy) => {
  const { ledger, row } = source;
  const { whole } = rules;
  const { fresh, sale, replay, live, rest } = whole;
  const first = and(
    eq(ledger, fresh.ledger),
    compare[fresh.relation](row, fresh.status),
  );
  const book = matches(f, {
    answer: sale.answer,
    ledgerAfter: sale.ledger,
    rowAfter: sale.row,
    ticketDelta: sale.change,
  });
  const owner = eq(ledger, live.ledger);
  const repeat = matches(f, {
    answer: select(owner, live.answer, rest.answer),
    ledgerAfter: ledger,
    preserved: replay.preserved,
    rowAfter: select(owner, live.row, rest.row),
    ticketDelta: replay.change,
  });
  return select(
    held(f, row, rules.delivery),
    and(eq(f.answer, whole.held.answer), noWrite(f, source, rules.delivery)),
    and(eq(f.bundleAfter, whole.after.bundle), select(first, book, repeat)),
  );
};

/** Check the observed reply and effects against the source, not the new state. */
export const deliveryLaw = (
  f: Delivery,
  source: Source,
  rules: OrderPolicy,
) => {
  const { always, missing, present, whole } = rules.delivery;
  const { final, rest } = rules.receipt;
  const receipt = and(
    noWrite(f, source, rules.delivery),
    eq(f.answer, select(eq(source.row, final.row), final.answer, rest.answer)),
  );
  return and(
    matches(f, {
      linked: always.link,
      otherLegs: always.other,
      refunds: always.refunds,
    }),
    select(
      eq(source.bundle, missing.bundle),
      missingAnswer(f, source, rules),
      and(
        requireFlag(f.alarms, present.alarm),
        select(
          eq(source.bundle, whole.bundle),
          wholeOrder(f, source, rules),
          receipt,
        ),
      ),
    ),
  );
};

/** The final attempt and its replay must agree on cumulative totals. */
export const refundLaw = (
  f: Columns<typeof refundFields>,
  bundle: Value<string>,
  {
    always,
    refused,
    settled,
    blocked,
    completed,
    held,
    returned,
    reference,
  }: OrderPolicy["refund"],
) => {
  const count = select(f.refused, blocked.count, completed.count);
  const cash = select(f.refused, held.cash, returned.cash);
  return and(
    matches(f, {
      alarms: always.alarm,
      answer: select(f.refused, refused.answer, settled.answer),
      bundleAfter: bundle,
      held: select(f.refused, refused.claims, settled.claims),
      paymentLegs: count,
      places: always.places,
      plans: always.plans,
      refundCash: cash,
      refundLegs: count,
      refundsAfter: count,
      returned: cash,
      rowAfter: select(f.refused, refused.row, settled.row),
    }),
    or(requireFlag(f.refused, reference.result), f.referenceMatches),
  );
};
