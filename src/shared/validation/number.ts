// effects: pure
import * as v from "valibot";
import { parseOrNull } from "./parse.ts";
import { NonEmptyTextSchema } from "./string.ts";

/** A safe whole number no lower than `minimum`, answering `message` instead of
 *  valibot's own text when a caller gives one. */
export const integerAtLeast = (
  minimum: number,
  message?: string,
): v.GenericSchema<number> =>
  v.pipe(
    v.number(message),
    v.safeInteger(message),
    v.minValue(minimum, message),
  );

/** A finite number of zero or more. */
export const NonNegativeNumberSchema: v.GenericSchema<number> = v.pipe(
  v.number(),
  v.finite(),
  v.minValue(0),
);

/** A number that `isValid` accepts, answering `message` for any other value. */
export const numberWhere = (
  isValid: (value: number) => boolean,
  message: string,
) => v.pipe(v.number(message), v.check(isValid, message));

const isPositiveInteger = (value: number): boolean =>
  Number.isInteger(value) && value > 0;

/** A positive whole number, answering `message` for any other value. */
export const positiveIntegerSchema = (
  message: string,
): v.GenericSchema<number> => numberWhere(isPositiveInteger, message);

/** Clamp safe whole numbers to a range. Malformed numbers still throw. */
export const clampInteger = (
  minimum: number,
  maximum: number,
): ((value: number) => number) => {
  const integerSchema = integerAtLeast(Number.MIN_SAFE_INTEGER);
  return (value) =>
    Math.max(minimum, Math.min(maximum, v.parse(integerSchema, value)));
};

/**
 * Plain decimal integer strings: digits only, so no sign, fraction, exponent,
 * or trailing junk. The public helpers trim first.
 *
 * The app reads listing ids out of dynamic form keys like `select_<id>` and
 * `qty_<id>`, where a lenient `Number.parseInt` accepts `"5abc"` as `5`.
 * Validation of the digits before the coercion closes that.
 */
type IntSchema = v.GenericSchema<string, number>;

export const NonNegativeIntSchema: IntSchema = v.pipe(
  NonEmptyTextSchema,
  v.digits(),
  v.transform(Number),
  v.safeInteger(),
);
export const PositiveIntSchema: IntSchema = v.pipe(
  NonNegativeIntSchema,
  v.minValue(1),
);

const parseIntWithSchema = (schema: IntSchema, value: string): number | null =>
  parseOrNull(schema, value.trim());

/** One integer parser for the given schema, trimming first. */
const parseIntWith =
  (schema: IntSchema) =>
  (value: string): number | null =>
    parseIntWithSchema(schema, value);

/** Parse a strict non-negative decimal integer, or null when it is not one. */
export const parseNonNegativeInt = parseIntWith(NonNegativeIntSchema);

/** Parse a strict positive decimal integer, or null when it is not one. */
export const parsePositiveInt = parseIntWith(PositiveIntSchema);

/**
 * Plain signed decimal integer strings: an optional minus, then digits only,
 * so no fraction, exponent, or trailing junk. The public helper trims first.
 *
 * The attendee form reads payment and adjustment amounts out of text inputs,
 * where a lenient `Number` accepts `"1e3"` and `" 5 "`. Validation of the
 * digits before the coercion closes that. The adjustment amount is signed (a
 * negative forgives part of the debt), so the sign is part of the shape.
 */
const SignedIntSchema = v.pipe(
  NonEmptyTextSchema,
  v.regex(/^-?\d+$/),
  v.transform(Number),
  v.safeInteger(),
);

/** Parse a strict signed decimal integer, or null when it is not one. */
export const parseSignedInt = parseIntWith(SignedIntSchema);

/** Whether a number is a safe whole number of at least `minimum`. */
export const safeIntegerAtLeast =
  (minimum: number) =>
  (value: number): boolean =>
    Number.isSafeInteger(value) && value >= minimum;

/** Whether a number can be stored safely as a positive database id. */
export const isPositiveSafeInteger = safeIntegerAtLeast(1);
