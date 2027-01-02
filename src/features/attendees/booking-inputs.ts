// effects: pure
/** Booking-input rules shared by the surfaces that create or edit bookings:
 *  the admin form and the admin JSON API. Each rule lives here once, and every
 *  surface writes only its own refusal message around it. */

import * as v from "valibot";
import type { CreateAdjustment } from "#shared/checkout/complete.ts";
import { integerAtLeast, numberWhere } from "#shared/validation/number.ts";

/** The per-purchase cap a booking line's quantity must respect: one line never
 *  books more places than its listing allows in a single purchase. */
export const quantityOverCap = (quantity: number, cap: number): boolean =>
  quantity > cap;

/** The longest description a named one-off adjustment carries. */
export const ADJUSTMENT_DESCRIPTION_LIMIT = 200;

/** A named adjustment's amount is signed minor units and never zero:
 *  positive bills the attendee, negative forgives part of the debt. */
const isValidAdjustmentAmount = (amount: number): boolean =>
  Number.isSafeInteger(amount) && amount !== 0;

/** Replace an `{at}` prefix in a schema message with the issue's `array[index]`
 *  path segment when present. */
export const formatIndexedIssue = (issue: v.BaseIssue<unknown>): string => {
  const path = issue.path;
  if (!issue.message.includes("{at}") || path === undefined) {
    return issue.message;
  }
  const indexPos = path.findIndex((item) => typeof item.key === "number");
  if (indexPos < 1) return issue.message;
  const arrayKey = path[indexPos - 1]?.key;
  const index = path[indexPos]?.key;
  return issue.message.replaceAll("{at}", `${String(arrayKey)}[${index}]`);
};

/** One booking line's optional agreed per-unit price (minor units). */
export const LinePriceSchema: v.OptionalSchema<
  v.GenericSchema<number>,
  undefined
> = v.optional(
  integerAtLeast(
    0,
    "{at}.price must be a whole number of pence or cents from 0",
  ),
);

const PAYMENT_ERROR =
  "{at}.amount must be a positive whole number of pence or cents";

/** One payment a booking records: a positive minor-unit amount received. */
export const PaymentItemSchema: v.GenericSchema<{ amount: number }, number> =
  v.pipe(
    v.object({ amount: integerAtLeast(1, PAYMENT_ERROR) }, PAYMENT_ERROR),
    v.transform(({ amount }) => amount),
  );

const ADJUSTMENT_OBJECT = v.object(
  {
    amount: numberWhere(
      isValidAdjustmentAmount,
      "{at}.amount must be a whole number of pence or cents, not zero",
    ),
    description: v.pipe(
      v.string("{at}.description must be text"),
      v.trim(),
      v.minLength(1, "{at}.description must be text"),
      v.maxLength(
        ADJUSTMENT_DESCRIPTION_LIMIT,
        `{at}.description must be ${ADJUSTMENT_DESCRIPTION_LIMIT} characters or fewer`,
      ),
    ),
    taxable: v.optional(v.boolean("{at}.taxable must be true or false")),
  },
  "{at} must name a description and an amount",
);

type AdjustmentParsed = v.InferOutput<typeof ADJUSTMENT_OBJECT>;

const toAdjustment = ({
  amount,
  description,
  taxable,
}: AdjustmentParsed): CreateAdjustment =>
  taxable === undefined
    ? { amount, description }
    : { amount, description, taxable };

type AdjustmentInput = v.InferInput<typeof ADJUSTMENT_OBJECT>;

const adjustmentSchema = (
  allow: (item: AdjustmentParsed) => boolean,
  message: string,
): v.GenericSchema<AdjustmentInput, CreateAdjustment> =>
  v.pipe(ADJUSTMENT_OBJECT, v.check(allow, message), v.transform(toAdjustment));

/** One named adjustment on booking create. Positive bills, negative forgives.
 *  Taxable only applies to a positive charge. */
export const AdjustmentItemSchema: v.GenericSchema<
  AdjustmentInput,
  CreateAdjustment
> = adjustmentSchema(
  ({ amount, taxable }) => !taxable || amount > 0,
  "{at}.taxable only applies to a charge, not a writeoff",
);

/** One named adjustment on booking update: taxable is create-only. */
export const UpdateAdjustmentItemSchema: v.GenericSchema<
  AdjustmentInput,
  CreateAdjustment
> = adjustmentSchema(
  ({ taxable }) => taxable !== true,
  "{at}.taxable only applies when a booking is created",
);
