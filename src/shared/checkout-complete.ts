/**
 * Booking-ledger helpers shared by the paid and free checkout paths.
 *
 * Paid and free flows both commit a booking, modifier stock, and sale/payment
 * legs in ONE libsql batch via {@link bookingBatchPlan} and
 * `createBookingAtomic`. A fully-discounted or zero-deposit booking records
 * the same ledger facts as a paid one. The two paths differ only in where the
 * currency, business time, and event id come from. Admin manual-add posts
 * inside its create transaction via {@link apiCreateLedgerPoster}.
 */

import { attendeeAccount, WORLD, WRITEOFF } from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import { ledgerTx } from "#accounting/ledger-tx.ts";
import {
  MANUAL_ATTENDEE_CHARGE,
  MANUAL_ATTENDEE_WRITEOFF,
} from "#accounting/manual-entries.ts";
import { bookingEventGroup, mapBooking } from "#accounting/mappers.ts";
import { legReference, type RefPart } from "#accounting/refs.ts";
import { encrypt } from "#crypto/encryption.ts";
import type {
  AttendeeCreationWork,
  BookingBatchPlan,
} from "#db/attendees/create.ts";
import type { TxScope } from "#db/client.ts";
import type { ModifierUsage } from "#db/modifier-usage.ts";
import { tables } from "#db/select/tables.ts";
import { update } from "#db/write.ts";
import { sum, sumOf } from "#fp";
import type { TaggedPaymentReference } from "#payment/provider-reference.ts";
import {
  type BookingLedgerContext,
  bookingFactsFromOrder,
  owedOrderForLedger,
} from "#shared/checkout-ledger.ts";
import type { PricedOrder } from "#shared/checkout-pricing.ts";
import { mapWithState } from "#shared/fp-cells.ts";
import type { AccountRef, TransferInput } from "#shared/ledger/types.ts";
import { nowIso } from "#shared/now.ts";
import { requireValue } from "#shared/required-value.ts";
import { taxedChargeReferenceParts } from "#shared/tax/charges.ts";
import { postInitialTaxAssessmentTx } from "#shared/tax/store.ts";

/**
 * The attendee id stitched into booking facts when building legs for the
 * single-batch path. References and event group derive from the payment
 * session id (see mapBooking), never the attendee id. Any valid placeholder
 * yields the right keys. An in-batch subquery splices the real id into each
 * leg's account at write time. */
const BATCH_LEG_ATTENDEE_PLACEHOLDER = 1;

/**
 * Build the {@link BookingBatchPlan} for single-batch checkout. Includes
 * modifier stock, ledger legs keyed on `eventId`, and optional paid-session
 * finalization for the same batch. The paid path keys `eventId` on its
 * payment session id, so legs are attendee-id-independent and can be built
 * before the attendee exists. */
export const bookingBatchPlan = async (
  usages: ModifierUsage[],
  ledger: { pricedOrder: PricedOrder; occurredAt: string; eventId: string },
  finalize?: {
    paymentReference: TaggedPaymentReference | null;
    sessionId: string;
  },
): Promise<BookingBatchPlan> => ({
  ...(finalize !== undefined ? { finalize } : {}),
  bookingGroup: await bookingEventGroup(ledger.eventId),
  legs: await mapBooking(
    bookingFactsFromOrder(ledger.pricedOrder, {
      attendeeId: BATCH_LEG_ATTENDEE_PLACEHOLDER,
      eventId: ledger.eventId,
      occurredAt: ledger.occurredAt,
    }),
  ),
  taxAssessment: ledger.pricedOrder.tax,
  usages,
});

/**
 * Post a booking's ledger legs inside the create transaction and stamp the
 * order's `listing_attendees` rows with its event group. That lets per-row
 * amount-paid and outstanding-balance projections resolve these exact legs. A
 * fully-free order posts no legs and leaves `ledger_event_group` '' (its money
 * projects to 0). Shared by paid, free, and provider-less owed booking posters.
 */
export const postBookingLegsTx = async (
  tx: TxScope,
  attendeeId: number,
  legs: Awaited<ReturnType<typeof mapBooking>>,
): Promise<void> => {
  await ledgerTx.post(tx, legs);
  const [firstLeg] = legs;
  if (firstLeg !== undefined) {
    // Fill only rows still missing their order's link, so the stamp stays per
    // ORDER. Rows this order did not create (earlier orders or merge-moved
    // rows) keep their existing group.
    await tx.execute(
      update(tables.listing_attendees, {
        ledgerEventGroup: firstLeg.eventGroup,
      }).where({ attendeeId: attendeeId, ledgerEventGroup: "" }),
    );
  }
};

/** One named one-off amount an API create records. `amount` is signed minor
 * units: positive bills the attendee (a charge), negative forgives part of the
 * debt (a writeoff). `description` is the label the Ledger tab shows. A
 * `taxable` charge, such as delivery, counts in the order's tax. */
export type CreateAdjustment = {
  amount: number;
  description: string;
  taxable?: boolean;
};

/** The amounts of the taxable adjustments, in list order. These are the
 * charges the tax basis carries. */
export const taxableChargeAmounts = (
  adjustments: readonly CreateAdjustment[],
): number[] =>
  adjustments.flatMap((adjustment) =>
    adjustment.taxable === true ? [adjustment.amount] : [],
  );

/** What the attendee owes once the receipts are in. The order total holds the
 * lines, the taxable adjustments and the tax. The payments come off it. The
 * other adjustments add their signed amount. */
export const remainingBalanceOf = (
  order: PricedOrder,
  receipts: CreateReceipts,
): number =>
  order.tax.total -
  sum(receipts.payments) +
  sumOf((adjustment: CreateAdjustment) => adjustment.amount)(
    receipts.adjustments.filter((adjustment) => adjustment.taxable !== true),
  );

/** The adjustments with each taxable charge at the amount the tax assessment
 * keeps as income. Tax added on top changes nothing. Tax inside the amount
 * comes out of it, and the tax leg carries that share. */
const adjustmentsAfterTax = (
  adjustments: readonly CreateAdjustment[],
  charges: readonly { gross: number }[],
): CreateAdjustment[] =>
  mapWithState(adjustments, 0, (next, adjustment) =>
    adjustment.taxable === true
      ? [
          next + 1,
          {
            ...adjustment,
            amount: requireValue(
              charges[next],
              "Missing tax assessment for taxable charge",
            ).gross,
          },
        ]
      : [next, adjustment],
  );

/** The money an API create records beyond the priced lines: payments already
 * received, and named one-off adjustments. */
export type CreateReceipts = {
  adjustments: CreateAdjustment[];
  payments: number[];
};

/** The receipts of a create that records no money beyond its priced lines. */
export const NO_RECEIPTS: CreateReceipts = { adjustments: [], payments: [] };

/** One receipt leg (a payment or an adjustment) in its event group. A distinct
 * per-leg reference keeps each independent for refunds and display. */
const receiptLeg = async (
  ctx: BookingLedgerContext,
  group: string,
  refParts: RefPart[],
  leg: {
    amount: number;
    destination: AccountRef;
    kind: string;
    memo?: string | undefined;
    source: AccountRef;
  },
): Promise<TransferInput> => {
  const { memo, ...rest } = leg;
  return {
    ...rest,
    ...(memo === undefined ? {} : { memo }),
    eventGroup: group,
    occurredAt: ctx.occurredAt,
    reference: await legReference(refParts),
  };
};

/** One adjustment leg, in the exact shape a manual attendee charge or writeoff
 * posts. The WRITEOFF contra sits on the far side. The manual entry kind makes
 * the order total count a charge, and the Ledger tab labels it. The operator's
 * description is free text, so it is owner-key encrypted before the `memo`
 * column stores it. */
const adjustmentLeg = async (
  attendee: AccountRef,
  adjustment: CreateAdjustment,
  refParts: RefPart[],
  ctx: BookingLedgerContext,
  group: string,
): Promise<TransferInput> => {
  const charge = adjustment.amount > 0;
  return receiptLeg(ctx, group, refParts, {
    amount: Math.abs(adjustment.amount),
    destination: charge ? WRITEOFF : attendee,
    kind: charge ? MANUAL_ATTENDEE_CHARGE : MANUAL_ATTENDEE_WRITEOFF,
    memo: await encrypt(adjustment.description),
    source: charge ? attendee : WRITEOFF,
  });
};

/** The reference parts of one adjustment leg. A taxed charge names its booking
 * order and its position among the taxed charges, which is its position in
 * the stored tax. Any other adjustment names its index in the list. */
const adjustmentRefParts = (
  adjustments: readonly CreateAdjustment[],
  adjustment: CreateAdjustment,
  index: number,
  ctx: BookingLedgerContext,
  group: string,
): RefPart[] =>
  adjustment.taxable === true
    ? taxedChargeReferenceParts(
        group,
        taxableChargeAmounts(adjustments.slice(0, index)).length,
      )
    : ["api-adjustment", ctx.eventId, index];

/** Which event group a receipt leg posts under, given its kind and its index
 * in the caller's list. The create shares the booking's group. An update
 * gives each receipt its own group, so the booking's stored group never
 * changes. */
type ReceiptGroupFor = (
  kind: "adjustment" | "payment",
  index: number,
) => Promise<string>;

/** The legs of the money received and the named adjustments, in list order:
 * every payment, then every adjustment. A leg's reference names the booking
 * and the receipt's index, so the same list always derives the same
 * references. The create and the update both build their legs here. */
export const receiptLegs = async (
  ctx: BookingLedgerContext,
  receipts: CreateReceipts,
  groupFor: ReceiptGroupFor,
): Promise<TransferInput[]> => {
  const attendee = attendeeAccount(ctx.attendeeId);
  return [
    ...(await Promise.all(
      receipts.payments.map(async (amount, index) =>
        // One payment leg per received payment: cash from the world into the
        // attendee.
        receiptLeg(
          ctx,
          await groupFor("payment", index),
          ["api-payment", ctx.eventId, index],
          {
            amount,
            destination: attendee,
            kind: KIND.payment,
            source: WORLD,
          },
        ),
      ),
    )),
    ...(await Promise.all(
      receipts.adjustments.map(async (adjustment, index) => {
        const group = await groupFor("adjustment", index);
        return adjustmentLeg(
          attendee,
          adjustment,
          adjustmentRefParts(
            receipts.adjustments,
            adjustment,
            index,
            ctx,
            group,
          ),
          ctx,
          group,
        );
      }),
    )),
  ];
};

/** The booking context of an API receipt: the attendee, the event id every
 * receipt reference carries, and the time the legs record. The create and the
 * update derive the same references from it. */
export const receiptContext = (attendeeId: number): BookingLedgerContext => ({
  attendeeId,
  eventId: String(attendeeId),
  occurredAt: nowIso(),
});

/**
 * The creation work for an API attendee create. Unlike the manual-add form,
 * the create body can carry a per-line price override, payments already
 * received, and named adjustments. The poster records every leg of the money
 * at creation. It posts the gross `sale` legs at the lines' prices. It posts
 * one `payment` leg per received payment. It posts the charge/writeoff contra
 * legs. All legs share one event group, so a refund that reads the posted legs
 * back reverses every one of them exactly.
 */
export const apiCreateLedgerPoster =
  (order: PricedOrder, receipts: CreateReceipts): AttendeeCreationWork =>
  async (tx, attendeeId) => {
    const ctx = receiptContext(attendeeId);
    const legs = await mapBooking(
      bookingFactsFromOrder(owedOrderForLedger(order), ctx),
    );
    const group = await bookingEventGroup(ctx.eventId);
    await postBookingLegsTx(tx, attendeeId, [
      ...legs,
      ...(await receiptLegs(
        ctx,
        {
          ...receipts,
          adjustments: adjustmentsAfterTax(
            receipts.adjustments,
            order.tax.charges,
          ),
        },
        () => Promise.resolve(group),
      )),
    ]);
    // A free add posts no legs at all: the row still carries the group the
    // later refund reconciliation reads.
    if (legs.length === 0) {
      await tx.execute(
        update(tables.listing_attendees, { ledgerEventGroup: group }).where({
          attendeeId: attendeeId,
          ledgerEventGroup: "",
        }),
      );
    }
    await postInitialTaxAssessmentTx(
      tx,
      attendeeId,
      group,
      order.tax,
      ctx.occurredAt,
    );
  };
