import { deliveryFields } from "./sealed-order-deliveries.ts";
import { FAILURE_CUTOFF, retentionFields } from "./sealed-order-observed.ts";
import { receiptFields } from "./sealed-order-receipts.ts";
import { refundFields } from "./sealed-order-replay.ts";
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
} from "./symbolic.ts";

/** One paid checkout for one place at 600 pence. A repeated message must
 * not refund the live ticket after a price rise or grant a second place.
 * The delivery producer runs settlePaymentCallback. The retention producer
 * runs runDatabasePruning. Only cleanup also has Square observations.
 * The model assumes an atomic sale and supplied provider replies. It does
 * not prove SQL isolation, eventual delivery or provider truth. */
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
const providers = values("stripe", "square");
const counts = values(0, 1);
const rowStates = names("RowStates");

const compatible = (b: Value<string>, r: Value<string>, l: Value<string>) =>
  and(
    implies(eq(r, "finalized"), eq(l, "booked")),
    implies(eq(r, "failed"), neq(l, "booked")),
    implies(eq(r, "refund_pending"), eq(l, "unrecorded")),
    implies(
      eq(b, "receipt"),
      not(inSet(r, values("reserved", "refund_pending"))),
    ),
  );

/** The expected sources do not come from the observed rows. A missing
 * observation must break the initial law, not remove a possible start. */
const deliveryCoverage = every(values("order", "receipt", "gone"), (b) =>
  every(values("none", "reserved", "finalized", "failed"), (r) =>
    every(values("unrecorded", "booked", "orphaned"), (l) =>
      every(booleans, (stale) =>
        implies(
          and(compatible(b, r, l), implies(stale, eq(r, "reserved"))),
          some(deliveries, (f) =>
            matches(f, { bundle: b, ledgerBefore: l, rowBefore: r, stale }),
          ),
        ),
      ),
    ),
  ),
);

const refundCoverage = every(values(1, 2, 3, 4), (pass) =>
  some(attempts, (f) => {
    const first = eq(pass, 1);
    const last = eq(pass, 4);
    const before = select(
      first,
      "none",
      select(last, "failed", "refund_pending"),
    );
    return and(
      matches(f, {
        bundle: select(first, "order", "gone"),
        pass,
        refundsBefore: select(last, 1, 0),
        refused: lte(pass, 2),
        rowBefore: before,
      }),
      some(retention, (t) =>
        and(
          matches(t, { age: f.age, provider: "stripe" }),
          implies(eq(f.bundle, "gone"), t.removed),
        ),
      ),
    );
  }),
);

const finals = values("finalized", "failed");
const clockCoverage = every(providers, (p) => {
  const observed = (test: (t: Columns<typeof retentionFields>) => Condition) =>
    some(retention, (t) => and(eq(t.provider, p), test(t)));
  return and(
    observed((t) => eq(t.age, 0)),
    observed((t) => eq(t.age, t.deadline)),
    observed((t) => t.removed),
    observed((t) => eq(t.age, FAILURE_CUTOFF)),
    observed((t) => and(eq(t.age, FAILURE_CUTOFF + 1), t.removedFailure)),
  );
});

const orderCoverage = and(
  deliveryCoverage,
  refundCoverage,
  clockCoverage,
  every(receipts, (f) => inSet(f.rowBefore, finals)),
  every(finals, (r) => some(receipts, (f) => eq(f.rowBefore, r))),
  // A settled writer can keep a receipt for a sale. A rejection cannot.
  every(rejected, (f) =>
    and(inSet(f.rowBefore, rowStates), neq(f.rowBefore, "finalized")),
  ),
  every(values("none", "failed"), (r) =>
    some(rejected, (f) => eq(f.rowBefore, r)),
  ),
);

const onClock = (t: Columns<typeof retentionFields>) =>
  eq(t.provider, provider);
const ages = matchingValues(retention, onClock, (t) => t.age);

/** The counts survive loss of either temporary record and attendee deletion. */
const orderSafety = and(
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
  safe,
  compatible(bundle, row, ledger),
  implies(eq(ledger, "booked"), eq(bookings, 1)),
  implies(eq(ledger, "unrecorded"), eq(bookings, 0)),
  implies(eq(refunds, 1), and(eq(ledger, "orphaned"), eq(bookings, 0))),
  implies(
    eq(bundle, "gone"),
    every(retention, (t) => implies(onClock(t), gt(age, t.deadline))),
  ),
);

type Delivery = Columns<typeof deliveryFields>;
const held = (f: Delivery) => and(eq(row, "reserved"), not(f.stale));
const noWrite = (f: Delivery) =>
  matches(f, {
    bundleAfter: bundle,
    ledgerAfter: ledger,
    preserved: true,
    rowAfter: row,
    ticketDelta: 0,
  });

/** Only a lost order without a settlement or a live hold needs an alarm. */
const missingAnswer = (f: Delivery) => {
  const settled = or(neq(ledger, "unrecorded"), eq(row, "failed"));
  const expected = select(
    settled,
    "settled",
    select(held(f), "held", "unreadable"),
  );
  return and(
    noWrite(f),
    matches(f, { alarms: eq(expected, "unreadable"), answer: expected }),
  );
};

const wholeOrder = (f: Delivery) => {
  const fresh = and(eq(ledger, "unrecorded"), neq(row, "failed"));
  const sale = matches(f, {
    answer: "booked",
    ledgerAfter: "booked",
    rowAfter: "finalized",
    ticketDelta: 1,
  });
  const live = eq(ledger, "booked");
  const replay = matches(f, {
    answer: select(live, "booked", "settled"),
    ledgerAfter: ledger,
    preserved: true,
    rowAfter: select(live, "finalized", "failed"),
    ticketDelta: 0,
  });
  return select(
    held(f),
    and(eq(f.answer, "held"), noWrite(f)),
    and(eq(f.bundleAfter, "receipt"), select(fresh, sale, replay)),
  );
};

/** A receipt proves settlement but cannot supply a buyer for a new ticket. */
const deliveryLaw = (f: Delivery) => {
  const receipt = and(
    noWrite(f),
    eq(f.answer, select(eq(row, "finalized"), "booked", "settled")),
  );
  return and(
    matches(f, { linked: true, otherLegs: 0, refunds: 0 }),
    select(
      eq(bundle, "gone"),
      missingAnswer(f),
      and(not(f.alarms), select(eq(bundle, "order"), wholeOrder(f), receipt)),
    ),
  );
};

const deliveryStep = choose(deliveries, (f) =>
  order.step(matches(f, { bundle, ledgerBefore: ledger, rowBefore: row }), {
    bookings: add(bookings, f.ticketDelta),
    bundle: f.bundleAfter,
    ledger: f.ledgerAfter,
    refunds: add(refunds, f.refunds),
    row: f.rowAfter,
    safe: stillPass(safe, deliveryLaw(f)),
  }),
);

/** A cancellation refusal leaves the refund claim intact. Completion and
 * its replay each show one payment and one refund for the same 600 pence. */
const refundLaw = (f: Columns<typeof refundFields>) => {
  const count = select(f.refused, 0, 1);
  const cash = select(f.refused, 0, 600);
  return and(
    matches(f, {
      alarms: false,
      answer: select(f.refused, "retry", "settled"),
      bundleAfter: bundle,
      held: select(f.refused, 1, 0),
      paymentLegs: count,
      places: 0,
      plans: 1,
      refundCash: cash,
      refundLegs: count,
      refundsAfter: count,
      returned: cash,
      rowAfter: select(f.refused, "refund_pending", "failed"),
    }),
    or(f.refused, f.referenceMatches),
  );
};

const refundStep = choose(attempts, (f) =>
  order.step(
    and(
      eq(provider, "stripe"),
      matches(f, { age, bundle, refundsBefore: refunds, rowBefore: row }),
      eq(ledger, select(eq(refunds, 0), "unrecorded", "orphaned")),
    ),
    {
      bundle: f.bundleAfter,
      ledger: select(eq(f.paymentLegs, 0), "unrecorded", "orphaned"),
      refunds: f.refundsAfter,
      row: f.rowAfter,
      safe: stillPass(safe, refundLaw(f)),
    },
  ),
);

const permitsReceipt = (table: typeof receipts) =>
  some(table, (f) => eq(f.rowBefore, row));
const keepReceipt = order.step(
  and(
    eq(bundle, "order"),
    or(permitsReceipt(receipts), permitsReceipt(rejected)),
    implies(eq(row, "none"), eq(ledger, "unrecorded")),
  ),
  { bundle: "receipt" },
);

const current = (t: Columns<typeof retentionFields>) =>
  and(onClock(t), eq(age, t.age));
const unresolved = and(eq(row, "reserved"), eq(ledger, "unrecorded"));
const prune = (guard: Condition, removal: "removed" | "removedFailure") =>
  and(
    guard,
    some(retention, (t) => and(current(t), t[removal])),
  );

/** Both cleanup jobs share a clock. The holder can finish a sale after
 * cleanup because it already read the whole order. */
export const orderRules = order.rules({
  actions: {
    AdvanceTime: choose(retention, (t) =>
      order.step(and(onClock(t), gt(t.age, age)), { age: t.age }),
    ),
    // A reservation has no attendee id. Only a final row names the owner.
    DeleteAttendee: order.step(eq(ledger, "booked"), {
      ledger: "orphaned",
      row: select(eq(row, "reserved"), "reserved", "none"),
    }),
    DeliveryStep: deliveryStep,
    KeepReceipt: keepReceipt,
    LoseBookingRow: order.step(eq(row, "finalized"), { row: "none" }),
    PruneBundle: order.step(prune(neq(bundle, "gone"), "removed"), {
      bundle: "gone",
    }),
    // Only the unprotected refusal shares this clock. A pending refund
    // includes a separate held claim. Its callback row can age separately.
    // Without a receipt or ledger entry, the whole order can still book
    // after the refusal expires, notably on the longer Square clock.
    PruneFailure: order.step(prune(eq(row, "failed"), "removedFailure"), {
      row: "none",
      safe: stillPass(safe, gt(age, FAILURE_CUTOFF)),
    }),
    RefundStep: refundStep,
    ReleaseReserved: order.step(eq(row, "reserved"), { row: "none" }),
    ReserveStep: order.step(and(eq(bundle, "order"), eq(row, "none")), {
      row: "reserved",
    }),
    SettleBooked: order.step(unresolved, {
      bookings: add(bookings, 1),
      ledger: "booked",
      row: "finalized",
    }),
    SettleFailed: order.step(unresolved, { row: "failed" }),
  },
  safety: orderSafety,
  start: choose(providers, (p) =>
    order.start({
      age: 0,
      bookings: 0,
      bundle: "order",
      ledger: "unrecorded",
      provider: p,
      refunds: 0,
      row: "none",
      safe: orderCoverage,
    }),
  ),
});
