/**
 * Read a paid session's signed metadata into the domain {@link BookingIntent}.
 *
 * The metadata JSON was serialized by our own checkout (buildMetadata), but it
 * is never trusted on the way back in. The assembled booking is parsed against
 * {@link BookingIntentSchema}, so a drifted, tampered, or foreign blob fails
 * closed here. Wrong values therefore never reach fulfilment after the buyer
 * has already paid.
 */

import * as v from "valibot";
import { openCheckoutBundle } from "#db/checkout-bundles.ts";
import { readStagedCheckoutAnswersOrNull } from "#db/checkout-pending-answers.ts";
import {
  type BookingIntent,
  BookingIntentSchema,
  type CheckoutTextAnswers,
} from "#shared/booking-intent.ts";
import { nowIso } from "#shared/now.ts";
import type {
  SessionMetadata,
  ValidatedPaymentSession,
} from "#shared/payments.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  extractSessionMetadata,
  isReceiptRecord,
} from "#shared/session-metadata.ts";
import { NO_TAX } from "#shared/tax/types.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";

/** The listing id that the verified checkout metadata names. */
export const requireSignedListingId = (
  session: ValidatedPaymentSession,
): number =>
  requireValue(
    parsePositiveInt(session.metadata.listing),
    `Signed session ${session.id} names no listing`,
  );

/**
 * The ledger occurredAt for a payment: the provider's checkout time — the
 * customer's business time. A late webhook, an old redirect, or a stale retry
 * still books on the day they paid. Falls back to the processing clock only
 * when the provider gave no timestamp.
 */
export const businessTime = (session: ValidatedPaymentSession): string =>
  session.createdAt ?? nowIso();

/** Read one JSON metadata field. The value is what the field holds when it
 * has one, and the field's own fallback when it is empty. A `null` return
 * means the text is not readable JSON at all. Nothing in a booking can be
 * null, so unreadable text fails the whole booking below rather than one
 * field going quietly missing. */
const jsonMetaField =
  (fallback: unknown) =>
  (json: string | undefined): unknown => {
    if (!json) return fallback;
    try {
      return JSON.parse(json);
    } catch {
      return null;
    }
  };

/** Answers, free-text answers, and child tickets are all absent when the
 * checkout sent none. Modifiers are an empty list. */
const parseAnswerRefs = jsonMetaField(undefined);
const parseModifierRefs = jsonMetaField([]);
const parseTaxPolicy = jsonMetaField(NO_TAX);

/** The lines being booked. A checkout with none is not a booking, so an empty
 * field reads as nothing the schema will accept. */
const parseBookingItems = jsonMetaField(null);

/** A whole number a booking counts with, or nothing when the field is empty.
 * A field holding something that is not a whole number becomes a number the
 * booking schema refuses, so the reading fails instead of counting wrong. */
const wholeNumberField = (raw: string): number | undefined =>
  raw ? Number(raw) : undefined;

/** A validated session or a rejected one: anything that holds the checkout's
 * metadata. */
type HasMetadata = { readonly metadata: SessionMetadata };

/** What a session's order turned out to be. A sealed order that cannot be
 * opened differs from fields that do not make a booking. Only the sealed
 * order leaves a paid buyer with no record at all. */
export type SessionOrder =
  | { status: "read"; intent: BookingIntent; receipt: boolean }
  | { status: "unreadable" }
  | { status: "order_missing" | "order_unreadable" };

/** The booking that a set of order fields describes, or `unreadable`. Text
 * that a checkout from the earlier release staged takes the place of the
 * order's own text. */
const orderFrom = (
  metadata: SessionMetadata,
  receipt: boolean,
  stagedText: CheckoutTextAnswers | null,
): SessionOrder => {
  const result = v.safeParse(BookingIntentSchema, {
    address: metadata.address,
    allocations: parseAnswerRefs(metadata.allocations),
    balanceAttendeeId: wholeNumberField(metadata.balance_attendee_id),
    date: metadata.date || null,
    dayCount: wholeNumberField(metadata.day_count),
    email: metadata.email,
    items: parseBookingItems(metadata.items),
    listingAnswerIds: parseAnswerRefs(metadata.answer_ids),
    modifiers: parseModifierRefs(metadata.modifiers),
    name: metadata.name,
    phone: metadata.phone,
    reservationAmount: metadata.reservation_amount || undefined,
    siteTokenIndex: metadata.site_token_index || undefined,
    special_instructions: metadata.special_instructions,
    taxPolicy: parseTaxPolicy(metadata.tax_policy),
    textAnswers: stagedText ?? parseAnswerRefs(metadata.checkout_text_answers),
    thankYouUrl: metadata.thank_you_url || undefined,
  });
  return result.success
    ? { intent: result.output, receipt, status: "read" }
    : { status: "unreadable" };
};

/** Whether the fields of an order read as a booking. */
export const readsAsBooking = (record: Record<string, string>): boolean =>
  orderFrom(extractSessionMetadata(record), false, null).status === "read";

/** The fields of a session's order, or why there are none. */
type OrderFields =
  | { status: "fields"; fields: SessionMetadata; receipt: boolean }
  | { status: "order_missing" | "order_unreadable" };

/**
 * Find a session's order. A Stripe or Square checkout names its sealed order
 * by token, and the order is opened from our database. A checkout that
 * carries its order in its own fields (SumUp, or one made before orders were
 * sealed) is read as it stands.
 */
const orderFieldsOf = async (
  metadata: SessionMetadata,
): Promise<OrderFields> => {
  if (metadata.bundle === "") {
    return {
      fields: metadata,
      receipt: isReceiptRecord(metadata),
      status: "fields",
    };
  }
  const bundle = await openCheckoutBundle(metadata.bundle);
  if (bundle.status !== "opened") return { status: `order_${bundle.status}` };
  return {
    fields: extractSessionMetadata(bundle.record),
    receipt: isReceiptRecord(bundle.record),
    status: "fields",
  };
};

/**
 * Read a paid session's booking out of its order. An order from the earlier
 * release names staged text instead of carrying it, so the staged text is
 * read beside the order.
 *
 * Everything is parsed against the schema before anyone sees it, so a drifted,
 * tampered, or foreign order fails here rather than after the buyer pays.
 */
export const readSessionOrder = async (
  session: Pick<ValidatedPaymentSession, "id" | "metadata" | "provider">,
): Promise<SessionOrder> => {
  const found = await orderFieldsOf(session.metadata);
  if (found.status !== "fields") return found;
  const stagedText =
    found.fields.text_answer_ids === ""
      ? null
      : await readStagedCheckoutAnswersOrNull(session);
  return orderFrom(found.fields, found.receipt, stagedText);
};

/** Read the booking a session's order describes, or null when it cannot be
 * read as one — a rejected session's order can predate the current shape.
 * A rejected session books nobody, so staged text plays no part. */
export const extractIntent = async ({
  metadata,
}: HasMetadata): Promise<BookingIntent | null> => {
  const found = await orderFieldsOf(metadata);
  if (found.status !== "fields") return null;
  const order = orderFrom(found.fields, found.receipt, null);
  return order.status === "read" ? order.intent : null;
};
