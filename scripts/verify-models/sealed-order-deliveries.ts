import { assertArrayIncludes, assertEquals } from "@std/assert";
import { bookingEventGroup, mapBooking } from "#accounting/mappers.ts";
import { postTransfers } from "#accounting/store.ts";
import { hmacHash } from "#crypto/hashing.ts";
import { deleteAttendee } from "#db/attendees/delete.ts";
import { openCheckoutBundle } from "#db/checkout-bundles.ts";
import { execute, queryOnePrimary } from "#db/client.ts";
import { updateListing } from "#db/listings/records.ts";
import { readSessionPaymentOrNull } from "#db/processed-payments.ts";
import { runDatabasePruning } from "#db/prune.ts";
import { sql } from "#db/sql.ts";
import { mapSequential, once } from "#fp";
import {
  type CallbackOutcome,
  settlePaymentCallback,
} from "#routes/api/payment-callback.ts";
import { missingOrderCallback } from "#routes/api/payment-processing/missing-order.ts";
import { requestSessionRefund } from "#routes/api/payment-processing/refunds.ts";
import { sessionStanding } from "#routes/api/payment-processing/session-standing.ts";
import type { TlaFact } from "#scripts/verify-models/data.ts";
import {
  isReceiptBundle,
  observedRowState,
  paidSession,
  type RowState,
  STRIPE_CLEANUP_AGE,
  seedRow,
  withSealedCheckout,
} from "#scripts/verify-models/sealed-order-observed.ts";
import {
  CHECKOUT_SESSION,
  type CheckoutProbe,
  checkoutPublicKey,
  seedHonouredCheckout,
} from "#scripts/verify-models/subscriptions/cancellation-checkout-fixture.ts";
import { MODEL_TIME } from "#scripts/verify-models/subscriptions/environment.ts";
import { STALE_RESERVATION_MS } from "#shared/limits.ts";
import type { ValidatedPaymentSession } from "#shared/payments.ts";
import { requireValue } from "#shared/required-value.ts";
import type { BookingLedgerDisposition } from "#shared/session-ledger.ts";

export const BUNDLES = ["order", "receipt", "gone"] as const;
type Bundle = (typeof BUNDLES)[number];

/** No final success without a ticket. A deleted ticket leaves the legs. */
const ROWS = {
  booked: ["none", "reserved", "finalized"],
  orphaned: ["none", "reserved", "failed"],
  unrecorded: ["none", "reserved", "failed"],
} as const satisfies Record<
  BookingLedgerDisposition["status"],
  readonly RowState[]
>;
export const LEDGER_STATES = Object.keys(ROWS);

/** Each unchecked provider outcome stops extraction, even on a new path. */
const ANSWERS = [
  "booked",
  "held",
  "settled",
  "unreadable",
] as const satisfies readonly CallbackOutcome["kind"][];

export const answerOf = (kind: CallbackOutcome["kind"]) =>
  requireValue(
    ANSWERS.find((known) => known === kind),
    `The sealed order model holds no answer "${kind}".`,
  );

/* jscpd:ignore-start -- static data, not code */
export const deliveryFields = {
  alarms: "Bool",
  answer: "Str",
  bundle: "Str",
  bundleAfter: "Str",
  ledgerAfter: "Str",
  ledgerBefore: "Str",
  linked: "Bool",
  otherLegs: "Int",
  preserved: "Bool",
  refunds: "Int",
  rowAfter: "Str",
  rowBefore: "Str",
  stale: "Bool",
  ticketDelta: "Int",
} as const;
/* jscpd:ignore-end */

export type Delivery = TlaFact<typeof deliveryFields>;

type Spec = {
  bundle: Bundle;
  ledger: string;
  row: RowState;
  stale: boolean;
};

/** A live hold at the cutoff and a stale hold one millisecond later. */
const SPECS = Object.entries(ROWS).flatMap(([ledger, rows]) =>
  rows.flatMap((row) =>
    BUNDLES.flatMap((bundle): Spec[] => {
      if (row !== "reserved") return [{ bundle, ledger, row, stale: false }];
      if (bundle === "receipt") return [];
      return [false, true].map((stale) => ({ bundle, ledger, row, stale }));
    }),
  ),
);

export const storedBundle = async (token: string): Promise<Bundle> => {
  const opened = await openCheckoutBundle(token);
  if (opened.status === "missing") return "gone";
  return isReceiptBundle(opened) ? "receipt" : "order";
};

type Stored = {
  legs: number;
  lines: number;
  otherLegs: number;
  owner: number | null;
  line: number | null;
  payment: number;
  places: number;
};

/** Count all places in this single-order database, even a duplicate with no
 * stamp. Only this session's own legs and line can establish its owner. */
const ticketSnapshot = async (group: string): Promise<Stored> =>
  requireValue(
    await queryOnePrimary<Stored>(sql`SELECT
      (SELECT COUNT(*) FROM transfers WHERE event_group = ${group}) AS legs,
      (SELECT COUNT(*) FROM transfers WHERE event_group != ${group}) AS otherLegs,
      (SELECT COALESCE(SUM(amount), 0) FROM transfers
        WHERE event_group = ${group} AND kind = 'payment') AS payment,
      COUNT(*) AS lines, COALESCE(SUM(quantity), 0) AS places,
      MIN(CASE WHEN ledger_event_group = ${group} AND listing_id = 1
               THEN attendee_id END) AS owner,
      MIN(id) AS line FROM listing_attendees`),
    "The checkout totals are missing.",
  );

const ledgerOf = ({ legs, owner }: Stored): keyof typeof ROWS => {
  if (legs === 0) return "unrecorded";
  return owner === null ? "orphaned" : "booked";
};

export const hasLostOrderAlarm = async (): Promise<boolean> => {
  const key = await hmacHash(CHECKOUT_SESSION);
  const name = `system-note:1:${JSON.stringify(["checkout_order_lost", key])}`;
  const note = await queryOnePrimary(sql`SELECT id FROM system_notes
    WHERE entity_type = 'listing' AND entity_id = 1 AND system_name = ${name}`);
  return note !== null;
};

/** Read the same source fields for a sale and a refund attempt. */
export const deliverySource = async (
  session: ValidatedPaymentSession,
  probe: CheckoutProbe,
) => ({
  bundle: await storedBundle(session.metadata.bundle),
  refundsBefore: probe.get().refunds,
  rowBefore: await observedRowState(session.id),
});

/** Each fault runs before readback. No control edits the observed effects. */
export type DeliveryFault =
  | "duplicate"
  | "refund"
  | "open"
  | "recorded"
  | "stray";

/** Observe both sides. A correct replay must preserve even the row identity
 * and cash of a ticket that the temporary payment row no longer names. */
const deliver = async (
  session: ValidatedPaymentSession,
  probe: CheckoutProbe,
  stale: boolean,
  fault?: DeliveryFault,
): Promise<Delivery> => {
  const group = await bookingEventGroup(session.id);
  const before = await ticketSnapshot(group);
  const { bundle, refundsBefore, rowBefore } = await deliverySource(
    session,
    probe,
  );
  const outcome =
    fault === "open" || fault === "recorded"
      ? await missingOrderCallback({
          reason: "order_missing",
          session,
          standing: { kind: fault },
        })
      : await settlePaymentCallback(session);
  if (fault === "duplicate") {
    await execute(sql`UPDATE listing_attendees SET quantity = quantity + 1
      WHERE ledger_event_group = ${group}`);
  }
  if (fault === "refund") await requestSessionRefund(session);
  if (fault === "stray") {
    const extra = await mapBooking({
      amountPaid: 600,
      attendeeId: 1,
      bookingFee: 0,
      eventId: "other-checkout",
      lines: [],
      modifiers: [],
      occurredAt: MODEL_TIME,
    });
    await postTransfers(extra);
  }
  const after = await ticketSnapshot(group);
  const rowAfter = await observedRowState(session.id);
  const payment = await readSessionPaymentOrNull(session.id);
  return {
    alarms: await hasLostOrderAlarm(),
    answer: answerOf(outcome.kind),
    bundle,
    bundleAfter: await storedBundle(session.metadata.bundle),
    ledgerAfter: ledgerOf(after),
    ledgerBefore: ledgerOf(before),
    linked:
      rowAfter !== "finalized" ||
      (after.owner !== null &&
        payment?.attendeeId === after.owner &&
        after.lines === 1 &&
        after.payment === session.amountTotal),
    otherLegs: after.otherLegs,
    preserved:
      before.line === after.line &&
      before.owner === after.owner &&
      before.lines === after.lines &&
      before.payment === after.payment &&
      before.legs === after.legs,
    refunds: probe.get().refunds - refundsBefore,
    rowAfter,
    rowBefore,
    stale,
    ticketDelta: after.places - before.places,
  };
};

const seedDelivery = async (spec: Spec): Promise<void> => {
  if (spec.ledger !== "unrecorded" && spec.row !== "finalized") {
    await seedHonouredCheckout(spec.ledger === "orphaned");
  }
  await seedRow(spec.row, CHECKOUT_SESSION);
  // A fresh decision on an old sale would now refund the live ticket.
  if (spec.ledger === "booked") await updateListing(1, { unitPrice: 900 });
};

const observeDelivery = (
  publicKey: string,
  spec: Spec,
  fault?: DeliveryFault,
) =>
  withSealedCheckout(publicKey, async (probe, clock) => {
    const session = await paidSession(spec.bundle === "receipt");
    if (spec.bundle === "gone") {
      clock.tick(STRIPE_CLEANUP_AGE);
      await runDatabasePruning();
    }
    await seedDelivery(spec);
    if (spec.row === "reserved") {
      if (spec.ledger === "unrecorded" && spec.bundle === "gone") {
        assertEquals(await sessionStanding(session.id, false), {
          kind: "reserved",
        });
      }
      clock.tick(STALE_RESERVATION_MS + Number(spec.stale));
    }
    return await deliver(session, probe, spec.stale, fault);
  });

export const observeDeliveries = once(async () => {
  const publicKey = await checkoutPublicKey();
  const rows = await mapSequential((spec: Spec) =>
    observeDelivery(publicKey, spec),
  )(SPECS);
  // A continuous history must agree with the isolated observations. Keep
  // one copy of each transition so a control changes exactly one fact.
  assertArrayIncludes(rows, await observeTicketHistory());
  return rows;
});

/** Replay the same checkout after the first receipt, then after deletion. */
export const observeTicketHistory = once(async () =>
  withSealedCheckout(await checkoutPublicKey(), async (probe) => {
    const session = await paidSession(false);
    const sale = await deliver(session, probe, false);
    await updateListing(1, { unitPrice: 900 });
    const duplicate = await deliver(session, probe, false);
    const payment = await readSessionPaymentOrNull(session.id);
    const owner = requireValue(payment?.attendeeId, "The ticket has no owner.");
    await deleteAttendee(owner);
    const deletion = await deliver(session, probe, false);
    return [sale, duplicate, deletion];
  }),
);

/** A wrong standing still runs the real missing-order writer. The stray
 * payment accompanies a receipt replay. The other faults follow row loss. */
const faultSource = (fault: DeliveryFault): Spec => {
  if (fault === "stray") {
    return {
      bundle: "receipt",
      ledger: "booked",
      row: "finalized",
      stale: false,
    };
  }
  if (fault === "open" || fault === "recorded") {
    return {
      bundle: "gone",
      ledger: "unrecorded",
      row: fault === "open" ? "failed" : "none",
      stale: false,
    };
  }
  return { bundle: "order", ledger: "booked", row: "none", stale: false };
};
export const observeFaultyReplay = async (
  fault: DeliveryFault,
): Promise<Delivery> =>
  observeDelivery(await checkoutPublicKey(), faultSource(fault), fault);
