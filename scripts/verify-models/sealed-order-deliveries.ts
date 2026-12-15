import { countRows, queryAll } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { once } from "#fp";
import {
  type CallbackOutcome,
  settlePaymentCallback,
} from "#routes/api/payment-callback.ts";
import {
  type ObservedRowState,
  observedRowState,
  paidSession,
  type RowState,
  seedRow,
  withSealedCheckout,
} from "#scripts/verify-models/sealed-order-observed.ts";
import {
  CHECKOUT_SESSION,
  checkoutPublicKey,
  recordCheckoutBooking,
  seedHonouredCheckout,
} from "#scripts/verify-models/subscriptions/cancellation-checkout-fixture.ts";
import { observeInOrder } from "#scripts/verify-models/subscriptions/environment.ts";

export type BundleState = "order" | "receipt" | "gone";

/** Whether the ledger holds any leg in the session's event groups. Both a
 * booking and a refunded placeholder write legs. */
export const LEDGER_STATES = ["unrecorded", "recorded"] as const;
export type LedgerState = (typeof LEDGER_STATES)[number];

/** The answers one delivery of this model can give, named by the callback
 * outcome that each becomes. */
const ANSWERS = [
  "booked",
  "held",
  "settled",
  "unreadable",
] as const satisfies readonly CallbackOutcome["kind"][];
export type Answer = (typeof ANSWERS)[number];

/** The answer of a callback outcome. An outcome outside the model stops the
 * producer, so a new production answer cannot pass as one of these. */
export const answerOf = (kind: CallbackOutcome["kind"]): Answer => {
  const answer = ANSWERS.find((known) => known === kind);
  if (answer === undefined) {
    throw new Error(`The sealed order model holds no answer "${kind}".`);
  }
  return answer;
};

/* jscpd:ignore-start -- static data, not code */
export const deliveryFields = {
  alarms: "Bool",
  answer: "Str",
  books: "Bool",
  bundle: "Str",
  claimed: "Bool",
  ledgerAfter: "Str",
  ledgerBefore: "Str",
  refunds: "Bool",
  rowAfter: "Str",
  rowBefore: "Str",
} as const;
/* jscpd:ignore-end */

export type Delivery = {
  readonly alarms: boolean;
  readonly answer: Answer;
  readonly books: boolean;
  readonly bundle: BundleState;
  /** Whether the payment row still claims the session. The standing read
   * observed in sealed-order-observed.ts decides it from the row's age. */
  readonly claimed: boolean;
  readonly ledgerAfter: LedgerState;
  readonly ledgerBefore: LedgerState;
  readonly refunds: boolean;
  readonly rowAfter: ObservedRowState;
  readonly rowBefore: RowState;
};

type ReadableSpec =
  | {
      readonly bundle: "order" | "receipt";
      readonly ledgerBefore: "recorded";
      readonly orphaned: boolean;
      readonly rowBefore: "none";
    }
  | {
      readonly bundle: "order" | "receipt";
      readonly ledgerBefore: LedgerState;
      readonly rowBefore: RowState;
    };

/** Every readable order or receipt delivery state. A fresh whole order with
 * no row and no leg is modeled separately by reserve and settle. No receipt
 * sits beside a reserved row. */
const READABLE_SPECS: readonly ReadableSpec[] = [
  /* jscpd:ignore-start -- static readable-bundle scenario matrix, not code */
  { bundle: "receipt", ledgerBefore: "unrecorded", rowBefore: "none" },
  {
    bundle: "order",
    ledgerBefore: "recorded",
    orphaned: false,
    rowBefore: "none",
  },
  {
    bundle: "order",
    ledgerBefore: "recorded",
    orphaned: true,
    rowBefore: "none",
  },
  {
    bundle: "receipt",
    ledgerBefore: "recorded",
    orphaned: false,
    rowBefore: "none",
  },
  {
    bundle: "receipt",
    ledgerBefore: "recorded",
    orphaned: true,
    rowBefore: "none",
  },
  /* jscpd:ignore-end */
  ...(["reserved", "finalized", "failed"] as const).flatMap((rowBefore) =>
    LEDGER_STATES.flatMap((ledgerBefore) =>
      (rowBefore === "reserved"
        ? (["order"] as const)
        : (["order", "receipt"] as const)
      ).map((bundle) => ({ bundle, ledgerBefore, rowBefore })),
    ),
  ),
];

const bookedTicketCount = async (): Promise<number> =>
  (
    await queryAll<{ id: number }>(
      sql`SELECT id FROM listing_attendees WHERE quantity > 0`,
    )
  ).length;

const hasLostOrderAlarm = async (): Promise<boolean> =>
  (
    await queryAll<{ id: number }>(
      sql`SELECT id FROM system_notes WHERE system_name LIKE ${'system-note:1:["checkout_order_lost",%'}`,
    )
  ).length > 0;

/** Run `settlePaymentCallback` on one readable order or receipt state and
 * read back the resulting row, ledger, tickets, refunds, and alarms. */
const observeReadableDelivery =
  (publicKey: string) =>
  (spec: ReadableSpec): Promise<Delivery> =>
    withSealedCheckout(publicKey, async (probe) => {
      if ("orphaned" in spec) {
        await seedHonouredCheckout(spec.orphaned);
      } else {
        await seedRow(spec.rowBefore, CHECKOUT_SESSION);
        if (spec.ledgerBefore === "recorded") await recordCheckoutBooking();
      }
      const session = await paidSession(spec.bundle === "receipt");
      const bookedBefore = await bookedTicketCount();
      const outcome = await settlePaymentCallback(session);
      return {
        alarms: await hasLostOrderAlarm(),
        answer: answerOf(outcome.kind),
        books: (await bookedTicketCount()) > bookedBefore,
        bundle: spec.bundle,
        claimed: spec.rowBefore !== "none",
        ledgerAfter:
          (await countRows("transfers")) > 0 ? "recorded" : "unrecorded",
        ledgerBefore: spec.ledgerBefore,
        refunds: probe.get().refunds > 0,
        rowAfter: await observedRowState(session.id),
        rowBefore: spec.rowBefore,
      };
    });

/** Observe every readable order and receipt delivery through production code. */
export const observeReadableDeliveries = once(
  async (): Promise<readonly Delivery[]> => {
    const publicKey = await checkoutPublicKey();
    return await observeInOrder(
      READABLE_SPECS,
      observeReadableDelivery(publicKey),
    );
  },
);
