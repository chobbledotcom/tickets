import { once } from "#fp";
import {
  type ModelText,
  readModel,
} from "#scripts/verify-models/compiler/language.ts";
import {
  add,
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
  matchingValues,
  names,
  neq,
  not,
  or,
  select,
  some,
  stillPass,
  type Value,
  values,
} from "#scripts/verify-models/compiler/symbolic.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { deliveryFields } from "./deliveries.ts";
import { bindSealedOrder, type OrderPolicy } from "./language.ts";
import { deliveryLaw, refundLaw, requireFlag } from "./laws.ts";
import { receiptFields } from "./receipts.ts";
import { refundFields } from "./refunds.ts";
import { retentionFields } from "./retention.ts";

/** A replay after a price rise must not grant another ticket or refund the
 * live one. The callback and cleanup tables come from settlePaymentCallback
 * and runDatabasePruning. SealedOrder.model supplies the independent laws. */
const order = machine({
  // Milliseconds from checkout or the time that the Square link became payable.
  age: "Int",
  // Places ever granted. An attendee delete does not reset this count.
  bookings: "Int",
  // The sealed buyer details, a receipt without them, or no bundle.
  bundle: "Str",
  // Money entries can name a live ticket, lack an owner, or be absent.
  ledger: "Str",
  // Selects the cleanup clock, not the source of callback observations.
  provider: "Str",
  // Provider refund requests so far, not the amount returned.
  refunds: "Int",
  // A hold, a final result, a failure with a separate refund claim, or no row.
  row: "Str",
  // Model evidence. A later success cannot erase a violation.
  safe: "Bool",
});
const { bundle, row, ledger, bookings, refunds, provider, age, safe } =
  order.state;
const deliveries = facts("DeliveryFacts", deliveryFields);
const attempts = facts("RefundFacts", refundFields);
const retention = facts("RetentionFacts", retentionFields);
const receipts = facts("ReceiptFacts", receiptFields);
const rejected = facts("RejectedReceiptFacts", receiptFields);
const rowStates = names("RowStates");
const compareAge = { equal: eq, later: gt, through: lte };
const requiredPair = (field: Value<string>, match: string, test: Condition) =>
  implies(eq(field, match), test);

const compatible = (
  { final, failed, pending, receipt }: OrderPolicy["compatible"],
  b: Value<string>,
  r: Value<string>,
  l: Value<string>,
) =>
  and(
    requiredPair(r, final.row, eq(l, final.ledger)),
    requiredPair(r, failed.row, neq(l, failed.ledger)),
    requiredPair(r, pending.row, eq(l, pending.ledger)),
    implies(
      eq(b, receipt.bundle),
      not(inSet(r, values(receipt.first, receipt.second))),
    ),
  );

/** A missing observation must break the verdict, not remove a possible start. */
const deliveryCoverage = (policy: OrderPolicy) => {
  const { bundles, rows, ledgers, stale } = policy.deliveries;
  const required = values(rows.first, rows.second, rows.third, rows.fourth);
  const money = values(ledgers.first, ledgers.second, ledgers.third);
  return every(values(bundles.first, bundles.second, bundles.third), (b) =>
    every(required, (r) =>
      every(money, (l) =>
        every(booleans, (late) =>
          implies(
            and(
              compatible(policy.compatible, b, r, l),
              implies(late, eq(r, stale.row)),
            ),
            some(deliveries, (f) =>
              matches(f, {
                bundle: b,
                ledgerBefore: l,
                rowBefore: r,
                stale: late,
              }),
            ),
          ),
        ),
      ),
    ),
  );
};

const refundCoverage = (rules: OrderPolicy["attempts"]) =>
  every(values<number>(...rules.passes.range), (pass) =>
    some(attempts, (f) => {
      const first = eq(pass, rules.first.attempt);
      const last = eq(pass, rules.last.attempt);
      const before = select(
        first,
        rules.first.row,
        select(last, rules.last.row, rules.between.row),
      );
      return and(
        matches(f, {
          bundle: select(first, rules.first.bundle, rules.later.bundle),
          pass,
          refundsBefore: select(last, rules.last.count, rules.before.count),
          refused: lte(pass, rules.refusal.attempt),
          rowBefore: before,
        }),
        some(retention, (t) =>
          and(
            matches(t, { age: f.age, provider: rules.clock.provider }),
            implies(eq(f.bundle, rules.clock.bundle), t.removed),
          ),
        ),
      );
    }),
  );

type Sample = Columns<typeof retentionFields>;
const clockCoverage = (
  p: Value<string>,
  rules: OrderPolicy["samples"],
  cutoff: number,
) => {
  const observed = (test: (t: Sample) => Condition) =>
    some(retention, (t) => and(eq(t.provider, p), test(t)));
  return and(
    observed((t) => eq(t.age, rules.first.age)),
    observed((t) => eq(t.age, t.deadline)),
    observed((t) => t[rules.removed.removal]),
    observed((t) => eq(t.age, cutoff)),
    observed((t) =>
      and(eq(t.age, cutoff + rules.cutoff.delay), t.removedFailure),
    ),
  );
};

const orderCoverage = (policy: OrderPolicy, clocks: Condition) => {
  const { settled, rejected: excluded, required } = policy.writers;
  const finals = values(settled.first, settled.second);
  return and(
    deliveryCoverage(policy),
    refundCoverage(policy.attempts),
    clocks,
    every(receipts, (f) => inSet(f.rowBefore, finals)),
    every(finals, (r) => some(receipts, (f) => eq(f.rowBefore, r))),
    every(rejected, (f) =>
      and(inSet(f.rowBefore, rowStates), neq(f.rowBefore, excluded.row)),
    ),
    every(values(required.first, required.second), (r) =>
      some(rejected, (f) => eq(f.rowBefore, r)),
    ),
  );
};

const onClock = (t: Sample) => eq(t.provider, provider);
const ages = matchingValues(retention, onClock, (t) => t.age);

/** Counts survive loss of either temporary record and attendee deletion. */
const orderSafety = (policy: OrderPolicy) => {
  const providers = values<string>(...policy.domain.providers.clocks);
  const counts = values<number>(...policy.domain.counts.range);
  const { verdict, live, empty, paid, lost } = policy.history;
  const safety = and(
    order.domains({
      age: ages,
      bookings: counts,
      bundle: names("BundleStates"),
      ledger: names("LedgerStates"),
      provider: providers,
      refunds: counts,
      row: rowStates,
      safe: booleans,
    }),
    requireFlag(safe, verdict.result),
    compatible(policy.compatible, bundle, row, ledger),
    requiredPair(ledger, live.ledger, eq(bookings, live.places)),
    requiredPair(ledger, empty.ledger, eq(bookings, empty.places)),
    implies(
      eq(refunds, paid.count),
      and(eq(ledger, paid.ledger), eq(bookings, paid.places)),
    ),
    implies(
      eq(bundle, lost.bundle),
      every(retention, (t) =>
        implies(onClock(t), compareAge[lost.comparison](age, t.deadline)),
      ),
    ),
  );
  return { providers, safety };
};

const deliveryStep = (policy: OrderPolicy) => {
  const fields = policy.deliver.take.result;
  return choose(deliveries, (f) =>
    order.step(matches(f, { bundle, ledgerBefore: ledger, rowBefore: row }), {
      bookings: add(bookings, f.ticketDelta),
      bundle: f[fields.bundle],
      ledger: f[fields.ledger],
      refunds: add(refunds, f.refunds),
      row: f[fields.row],
      safe: stillPass(safe, deliveryLaw(f, { bundle, ledger, row }, policy)),
    }),
  );
};

const refundStep = ({ process, refund }: OrderPolicy) => {
  const { before, after, take, clock } = process;
  return choose(attempts, (f) =>
    order.step(
      and(
        eq(provider, clock.provider),
        matches(f, { age, bundle, refundsBefore: refunds, rowBefore: row }),
        eq(
          ledger,
          select(eq(refunds, before.count), before.empty, before.paid),
        ),
      ),
      {
        bundle: f[take.result.bundle],
        ledger: select(eq(f.paymentLegs, after.count), after.empty, after.paid),
        refunds: f[take.result.refunds],
        row: f[take.result.row],
        safe: stillPass(safe, refundLaw(f, bundle, refund)),
      },
    ),
  );
};

const permitsReceipt = (table: typeof receipts) =>
  some(table, (f) => eq(f.rowBefore, row));
const keepReceipt = ({ permitted, empty, replace }: OrderPolicy["keep"]) =>
  order.step(
    and(
      eq(bundle, permitted.bundle),
      or(permitsReceipt(receipts), permitsReceipt(rejected)),
      implies(eq(row, empty.row), eq(ledger, empty.ledger)),
    ),
    { bundle: replace.bundle },
  );

const current = (t: Sample) => and(onClock(t), eq(age, t.age));
const unresolved = (required: OrderPolicy["book"]["unresolved"]) =>
  and(eq(row, required.row), eq(ledger, required.ledger));
const prune = (guard: Condition, removal: "removed" | "removedFailure") =>
  and(
    guard,
    some(retention, (t) => and(current(t), t[removal])),
  );
const replaceRow = ({ replace }: OrderPolicy["lose"]) =>
  order.step(eq(row, replace.before), { row: replace.after });

export const compileOrder = (text: ModelText) => {
  const policy = bindSealedOrder(text);
  const { domain, time, book, refuse, failure, start } = policy;
  const { remove, keep } = policy.delete;
  const { take } = policy.reserve;
  const { exists, sample, leave } = policy.prune;
  const { providers, safety } = orderSafety(policy);
  const cutoff = domain.cutoff.days * DAY_MS;
  const clocks = every(providers, (p) =>
    clockCoverage(p, policy.samples, cutoff),
  );
  return order.rules({
    actions: {
      AdvanceTime: choose(retention, (t) =>
        order.step(
          and(onClock(t), compareAge[time.tick.comparison](t.age, age)),
          { age: t.age },
        ),
      ),
      DeleteAttendee: order.step(eq(ledger, remove.before), {
        ledger: remove.after,
        row: select(eq(row, keep.row), keep.status, keep.rest),
      }),
      DeliveryStep: deliveryStep(policy),
      KeepReceipt: keepReceipt(policy.keep),
      LoseBookingRow: replaceRow(policy.lose),
      PruneBundle: order.step(
        prune(neq(bundle, exists.bundle), sample.removal),
        {
          bundle: leave.bundle,
        },
      ),
      PruneFailure: order.step(
        prune(eq(row, failure.sample.row), failure.sample.removal),
        {
          row: failure.leave.row,
          safe: stillPass(
            safe,
            compareAge[failure.check.comparison](age, cutoff),
          ),
        },
      ),
      RefundStep: refundStep(policy),
      ReleaseReserved: replaceRow(policy.release),
      ReserveStep: order.step(and(eq(bundle, take.bundle), eq(row, take.row)), {
        row: take.status,
      }),
      SettleBooked: order.step(unresolved(book.unresolved), {
        bookings: add(bookings, book.grant.places),
        ledger: book.grant.ledger,
        row: book.grant.row,
      }),
      SettleFailed: order.step(unresolved(refuse.unresolved), {
        row: refuse.fail.row,
      }),
    },
    safety,
    start: choose(providers, (p) =>
      order.start({
        age: start.age.age,
        bookings: start.money.places,
        bundle: start.records.bundle,
        ledger: start.money.ledger,
        provider: p,
        refunds: start.money.refunds,
        row: start.records.row,
        safe: orderCoverage(policy, clocks),
      }),
    ),
  });
};

export const orderRules = once(() => compileOrder(readModel("SealedOrder")));
