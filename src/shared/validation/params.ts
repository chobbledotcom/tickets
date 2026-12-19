// effects: pure
/**
 * Valibot adapters for `FormParams`, `URLSearchParams`, and `Request` queries.
 *
 * Every key is exposed as its full `string[]` list (`params.getAll`), never
 * flattened, so single-value fields reject repeats while multi-value fields
 * receive every submitted value.
 */

import * as v from "valibot";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";

type StringSchema<Out> = v.GenericSchema<string, Out>;
type ParamFieldSchema<Out> = v.GenericSchema<string[] | undefined, Out>;
type ParamSchema<Out> = v.GenericSchema<unknown, Out>;
type ParamSource = Request | URLSearchParams;

const ParamValuesSchema = v.optional(v.array(v.string()), []);

const toSearchParams = (source: ParamSource): URLSearchParams =>
  source instanceof URLSearchParams ? source : new URL(source.url).searchParams;

/** Group every key in `source` to its full `string[]` list of values. */
const paramLists = (source: ParamSource): Record<string, string[]> => {
  const params = toSearchParams(source);
  return Object.fromEntries(
    [...new Set(params.keys())].map((key) => [key, params.getAll(key)]),
  );
};

const safeParseResult = <Out>(
  schema: ParamSchema<Out>,
  input: unknown,
): Result<Out, string> => {
  const parsed = v.safeParse(schema, input, { abortPipeEarly: true });
  return parsed.success
    ? okResult(parsed.output)
    : errorResult(parsed.issues[0].message);
};

/** Wrap a string schema so every inner failure reports one domain message. */
const withMessage = <Out>(
  schema: StringSchema<Out>,
  message?: string,
): StringSchema<Out> =>
  message === undefined
    ? schema
    : v.pipe(
        v.string(message),
        v.rawTransform(({ addIssue, dataset, NEVER }) => {
          const parsed = v.safeParse(schema, dataset.value);
          if (parsed.success) return parsed.output;
          addIssue({ message });
          return NEVER;
        }),
      );

/** A parameter list of at most one value, trimmed (absent reads as `""`). */
export const singleTextParamSchema = (
  message?: string,
): v.GenericSchema<string[], string> =>
  v.pipe(
    v.array(v.string()),
    v.maxLength(1, message),
    v.transform((values) => (values[0] ?? "").trim()),
  );

/** A single-value parameter: accepts 0 or 1 occurrence, trims it, and validates
 *  it with `schema`. Repeated occurrences fail with `message` (or Valibot's
 *  max-length message when omitted). */
export const singleParam = <Out>(
  schema: StringSchema<Out>,
  message?: string,
): ParamFieldSchema<Out> =>
  v.pipe(
    ParamValuesSchema,
    singleTextParamSchema(message),
    withMessage(schema, message),
  );

/** A single-value parameter that falls back to `fallback` when absent,
 *  repeated, or invalid — for tolerant URL filters. */
export const paramOr = <Out, const Fallback>(
  schema: StringSchema<Out>,
  fallback: Fallback,
): ParamFieldSchema<Out | Fallback> => {
  const parser = singleParam(schema);
  return v.pipe(
    ParamValuesSchema,
    v.transform((values): Out | Fallback => {
      const parsed = v.safeParse(parser, values, { abortPipeEarly: true });
      return parsed.success ? parsed.output : fallback;
    }),
  );
};

/** A repeated parameter: trims every occurrence, drops blanks, and validates
 *  each remaining item against `itemSchema`. */
export const repeatedParam = <Out>(
  itemSchema: StringSchema<Out>,
  message?: string,
): ParamFieldSchema<Out[]> =>
  v.pipe(
    ParamValuesSchema,
    v.transform((values) =>
      values.map((value) => value.trim()).filter((value) => value !== ""),
    ),
    v.array(withMessage(itemSchema, message)),
  );

/** Parse form or query parameters against a Valibot schema, returning the typed
 *  output or the first validation error message. */
export const parseParams = <Out>(
  source: ParamSource,
  schema: ParamSchema<Out>,
): Result<Out, string> => safeParseResult(schema, paramLists(source));

/** Parse one repeated positive-id parameter, refusing any invalid value with
 *  `message`. */
export const parseIdList = (
  source: ParamSource,
  key: string,
  message: string,
): Result<number[], string> =>
  safeParseResult(
    repeatedParam(PositiveIntSchema, message),
    toSearchParams(source).getAll(key),
  );

/** Read query parameters against a schema whose fields declare fallbacks
 *  (such as `paramOr`), returning the parsed values directly. */
export const readSearchParams = <Out>(
  source: ParamSource,
  schema: ParamSchema<Out>,
): Out => v.parse(schema, paramLists(source));
