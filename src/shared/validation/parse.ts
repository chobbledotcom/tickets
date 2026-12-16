// effects: pure
import * as v from "valibot";
import { errorResult, okResult, type Result } from "#shared/result.ts";

/**
 * Run a valibot schema and give back its parsed value, or `null` when the input
 * does not pass. This is the single "try to parse, else null" step every
 * null-on-invalid parser in this folder is built on (money, number, …). The
 * `v.safeParse` call and its success check live in exactly one place.
 */
export const parseOrNull = <TSchema extends v.GenericSchema>(
  schema: TSchema,
  input: unknown,
): v.InferOutput<TSchema> | null => {
  const result = v.safeParse(schema, input);
  return result.success ? result.output : null;
};

/** A null-on-invalid parser for one schema: give the schema now, the input
 *  later. A form field and a stored value both read it. */
export const parserFor =
  <TSchema extends v.GenericSchema>(schema: TSchema) =>
  (input: unknown): v.InferOutput<TSchema> | null =>
    parseOrNull(schema, input);

/** A form validator for one schema: the first error message it gives, or null.
 *  The pipe stops at that first failing check. */
export const validatorFor =
  (schema: v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>) =>
  (value: unknown): string | null => {
    const result = v.safeParse(schema, value, { abortPipeEarly: true });
    return result.success ? null : result.issues[0].message;
  };

/** Parse with a schema or throw the caller's domain-specific error. The
 *  caller receives the issues, for an error that names them. */
export const parseOrThrow = <TSchema extends v.GenericSchema>(
  schema: TSchema,
  input: unknown,
  invalid: (
    issues: [v.InferIssue<TSchema>, ...v.InferIssue<TSchema>[]],
  ) => Error,
): v.InferOutput<TSchema> => {
  const result = v.safeParse(schema, input);
  if (!result.success) throw invalid(result.issues);
  return result.output;
};

/** Parse with a schema and return a `Result` carrying the first issue message
 *  on failure. */
export const parseResult = <TSchema extends v.GenericSchema>(
  schema: TSchema,
  input: unknown,
): Result<v.InferOutput<TSchema>> => {
  const result = v.safeParse(schema, input, { abortPipeEarly: true });
  return result.success
    ? okResult(result.output)
    : errorResult(result.issues[0].message);
};

/** Read a JSON document's text and check it against the schema — for response
 * bodies and other JSON text that must be both parseable and well-shaped. A
 * torn text or a wrong shape throws loudly. */
export const parseJson = <TSchema extends v.GenericSchema>(
  schema: TSchema,
  text: string,
): v.InferOutput<TSchema> => v.parse(schema, JSON.parse(text));
