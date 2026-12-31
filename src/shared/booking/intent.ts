// effects: pure
/**
 * What a booking is, as the data a payment carries.
 *
 * Everything here is a schema first. The writer and every reader parse against
 * the same declaration, so a drifted or tampered blob fails loudly instead of
 * producing a silently-wrong booking. Kept apart from the provider layer
 * because these facts outlive any one provider.
 */

import * as v from "valibot";
import type { ChildAllocation } from "#db/attendee-types.ts";
import type { LineTicket, TextAnswer } from "#db/question-types.ts";
import { requireValue } from "#shared/required-value.ts";
import { parseReservationAmount } from "#shared/reservation-amount.ts";
import { TaxPolicySchema } from "#shared/tax/types.ts";
import { integerAtLeast } from "#shared/validation/number.ts";
import {
  NonEmptyTextSchema,
  optionalStringThat,
} from "#shared/validation/string.ts";

/** A positive integer (≥ 1): a listing id or a group id. */
const positiveInt = integerAtLeast(1);

type BookingItemBase = { e: number; p: number; q: number };

/** One line of a booking: listing `e`, quantity `q`, line total `p` in minor
 *  units, and edge tag (`k` kind, `r` group id). The webhook rebuilds the
 *  line's nodeKey from the edge tag — see signed-metadata.ts.
 *
 *  Quantity 0 is allowed on purpose for an admin sentinel or a refunded or
 *  deleted listing. Later code keeps quantity 0 instead of reading it as 1.
 *  The edge tag is always a complete pair. Half of one otherwise quietly
 *  rebuilds the wrong nodeKey instead of failing. */
export type BookingItem =
  | (BookingItemBase & { k?: undefined; r?: undefined })
  | (BookingItemBase & { k: "p" | "g"; r: number });

const BookingItemSchema: v.GenericSchema<unknown, BookingItem> = v.pipe(
  v.object({
    e: positiveInt,
    k: v.optional(v.union([v.literal("p"), v.literal("g")])),
    p: v.pipe(v.number(), v.integer()),
    q: v.pipe(v.number(), v.integer(), v.minValue(0)),
    r: v.optional(positiveInt),
  }),
  v.check(
    (item) => (item.k === undefined) === (item.r === undefined),
    "edge tag k and r must both be present or both absent",
  ),
  v.transform((item) =>
    item.k === undefined
      ? { e: item.e, p: item.p, q: item.q }
      : {
          e: item.e,
          k: item.k,
          p: item.p,
          q: item.q,
          r: requireValue(item.r, "edge tag r is required with k"),
        },
  ),
);

const BookingItemsSchema = v.tupleWithRest(
  [BookingItemSchema],
  BookingItemSchema,
);
/** Compact modifier reference stored in session metadata: the modifier id and
 * the quantity taken. The webhook re-fetches the modifier by id and re-derives
 * its amount from the current database — provider metadata amounts are never
 * trusted. */
const ModifierRefSchema = v.strictObject({ i: positiveInt, q: positiveInt });
export type ModifierRef = v.InferOutput<typeof ModifierRefSchema>;

const TextAnswerSchema = v.strictObject({
  questionId: positiveInt,
  text: NonEmptyTextSchema,
});

const LineTextAnswerSchema = v.strictObject({
  ...TextAnswerSchema.entries,
  listingId: positiveInt,
  packageGroupId: integerAtLeast(0),
  parentListingId: integerAtLeast(0),
  unit: integerAtLeast(0),
});

/** The text that stays in the sealed order until the booking commits. */
export type CheckoutTextAnswers = {
  booking: TextAnswer[];
  lines?: (TextAnswer & LineTicket)[] | undefined;
};

const CheckoutTextAnswersSchema: v.GenericSchema<unknown, CheckoutTextAnswers> =
  v.strictObject({
    booking: v.array(TextAnswerSchema),
    lines: v.optional(v.array(LineTextAnswerSchema)),
  });
/**
 * Answers are filed under the listing they belong to, written the way a
 * listing id is written. Without this check, a malformed key never matches a
 * listing and its answers are silently dropped after payment. A key always
 * names a listing the order has a line for, because checkout builds these maps
 * from the order's own lines.
 */
const ListingKeySchema = v.pipe(
  v.string(),
  v.regex(/^[1-9][0-9]*$/u, "A listing key must be a listing id"),
);

const ChildAllocationSchema: v.GenericSchema<unknown, ChildAllocation> =
  v.object({
    childId: positiveInt,
    parentId: positiveInt,
    qty: positiveInt,
  });

/** Canonical booking facts persisted for a payment and sent through metadata. */
export const BookingIntentSchema = v.pipe(
  v.strictObject({
    address: v.string(),
    allocations: v.optional(v.array(ChildAllocationSchema)),
    balanceAttendeeId: v.optional(positiveInt),
    date: v.nullable(v.string()),
    dayCount: v.optional(positiveInt),
    email: v.string(),
    items: BookingItemsSchema,
    listingAnswerIds: v.optional(
      v.record(ListingKeySchema, v.array(positiveInt)),
    ),
    modifiers: v.array(ModifierRefSchema),
    name: v.string(),
    phone: v.string(),
    // A deposit that cannot be read is turned into nothing further down, which
    // reserves a place and leaves the whole price owed. The amount is checked
    // when the owner saves it, and that check is stricter than this one, so a
    // real setting always gets through here.
    reservationAmount: optionalStringThat(
      (raw) => parseReservationAmount(raw) !== null,
      "Reservation amount must be a readable amount",
    ),
    siteTokenIndex: v.optional(v.string()),
    special_instructions: v.string(),
    taxPolicy: v.optional(TaxPolicySchema),
    textAnswers: v.optional(CheckoutTextAnswersSchema),
    thankYouUrl: v.optional(v.string()),
  }),
  // Paying off a balance is one made-up line holding what is still owed, and
  // only that line is settled. Otherwise a second line is charged and then
  // neither booked nor refunded.
  v.check(
    (intent) =>
      intent.balanceAttendeeId === undefined || intent.items.length === 1,
    "Paying off a balance must be for one line only",
  ),
  // Same reason for anything added on top: settling a balance clears only the
  // line's own amount. Otherwise an add-on is charged and then left out of the
  // money record entirely. The page that starts a balance payment adds none,
  // and this keeps it that way.
  /* jscpd:ignore-start -- independent balance-payment schema invariant */
  v.check(
    (intent) =>
      intent.balanceAttendeeId === undefined || intent.modifiers.length === 0,
    "Paying off a balance cannot carry anything added on top",
  ),
  /* jscpd:ignore-end */
);

/** Processed booking intent extracted from payment session metadata. */
export type BookingIntent = v.InferOutput<typeof BookingIntentSchema>;
