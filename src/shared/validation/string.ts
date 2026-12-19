// effects: pure
import * as v from "valibot";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { guardFor } from "#shared/validation/guard.ts";
import { parseOrNull } from "#shared/validation/parse.ts";

/**
 * Shared string value types.
 *
 * TypeScript cannot prove that an arbitrary runtime `string` is non-empty, so
 * callers that need that invariant carry this branded type instead. The only
 * production paths into the brand are the helpers below, which validate at the
 * boundary and let downstream code avoid repeated empty-string checks.
 */
export type NonEmptyString = string & v.Brand<"NonEmptyString">;

/** Read a string with `message`, transform it, then validate the result. */
export const transformedStringSchema = <Middle, Output = Middle>(
  message: v.ErrorMessage<v.BaseIssue<unknown>> | undefined,
  transform: (text: string) => Middle,
  next: v.GenericSchema<Middle, Output>,
): v.GenericSchema<string, Output> =>
  v.pipe(v.string(message), v.transform(transform), next);

/** A text cleaned by `clean` and required to be non-empty. */
export const cleanedTextSchema = (
  message: v.ErrorMessage<v.BaseIssue<unknown>> | undefined,
  clean: (text: string) => string,
  emptyMessage: string | undefined,
): v.GenericSchema<string> =>
  transformedStringSchema(
    message,
    clean,
    v.pipe(v.string(), v.nonEmpty(emptyMessage)),
  );

/** A text that holds more than white space, trimmed, answering `message` when
 *  a caller names one. */
export const requiredTextSchema = (message?: string): v.GenericSchema<string> =>
  cleanedTextSchema(message, (text) => text.trim(), message);

export const RequiredTextSchema = requiredTextSchema();

export const NonEmptyTextSchema = v.pipe(v.string(), v.nonEmpty());
export const NonEmptyStringSchema: v.GenericSchema<string, NonEmptyString> =
  v.pipe(NonEmptyTextSchema, v.brand("NonEmptyString"));
export const OptionalStringSchema = v.optional(v.string());
export const NullableStringSchema = v.nullable(v.string());
export const OptionalNullableStringSchema = v.optional(NullableStringSchema);

/** Read an explicit blank as a domain value. A missing field is not blank. */
export const blankOr = <Value, Blank>(
  schema: v.GenericSchema<string, Value>,
  blank: Blank,
): v.GenericSchema<string, Value | Blank> =>
  v.union([
    v.pipe(
      v.literal(""),
      v.transform(() => blank),
    ),
    schema,
  ]);

/** A piece of text that can be left out, but has to pass the test when it is
 *  there. */
export const optionalStringThat = (
  passes: (value: string) => boolean,
  message?: string,
): v.OptionalSchema<v.GenericSchema<string>, undefined> =>
  v.optional(v.pipe(v.string(), v.check(passes, message)));

type NonEmptyLiteral<T extends string> = T extends "" ? never : T;

export const isNonEmptyString = guardFor(NonEmptyStringSchema);

export const parseNonEmptyString = (value: string): NonEmptyString | null =>
  parseOrNull(NonEmptyStringSchema, value);

/** The text trimmed of its ends, or the message a person reads when it holds
 *  only spaces. */
export const requiredTrimmedText = (
  value: string,
  message: string,
): Result<string> => {
  const trimmed = value.trim();
  return trimmed === "" ? errorResult(message) : okResult(trimmed);
};

export const nonEmptyString = <T extends string>(
  value: NonEmptyLiteral<T>,
  name = "value",
): NonEmptyString & T => {
  const parsed = parseNonEmptyString(value as string);
  if (parsed === null) throw new Error(`${name} must be non-empty`);
  return parsed as NonEmptyString & T;
};

/** Schema entries for fields that hold plain text: one for each name. */
export const stringFields = <const Key extends string>(
  ...names: Key[]
): Record<Key, v.StringSchema<undefined>> =>
  // Object.fromEntries drops the key names. The names are the type here.
  Object.fromEntries(names.map((name) => [name, v.string()])) as Record<
    Key,
    v.StringSchema<undefined>
  >;
