// effects: pure
/**
 * Valibot adapters for `FormParams`, `URLSearchParams`, and `Request` queries.
 *
 * Every key exposes its full `string[]` list (`params.getAll`), never flattened,
 * so single-value fields reject repeats while multi-value fields receive every
 * submitted value.
 */

import * as v from "valibot";
import { t } from "#i18n";
import { SingleTextParamSchema } from "#shared/param-faults.ts";
import type { Result } from "#shared/result.ts";
import { PositiveIntSchema } from "./number.ts";
import { parseResult } from "./parse.ts";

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

/** Wrap a schema so every inner failure reports one domain message. */
const withMessage = <In, Out>(
  schema: v.GenericSchema<In, Out>,
  message?: string,
): v.GenericSchema<In, Out> =>
  message === undefined
    ? schema
    : v.pipe(
        v.custom<In>(() => true),
        v.rawTransform(({ addIssue, dataset, NEVER }) => {
          const parsed = v.safeParse(schema, dataset.value, {
            abortPipeEarly: true,
          });
          if (parsed.success) return parsed.output;
          addIssue({ message });
          return NEVER;
        }),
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
    withMessage(v.pipe(SingleTextParamSchema, schema), message),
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
 *  each item against `itemSchema`. */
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

/** Parse form or query parameters against a Valibot schema and return the typed
 *  output or the first validation error message. */
export const parseParams = <Out>(
  source: ParamSource,
  schema: ParamSchema<Out>,
): Result<Out, string> => parseResult(schema, paramLists(source));

/** Parse one repeated positive-id parameter and refuse any invalid value with
 *  `message`. */
export const parseIdList = (
  source: ParamSource,
  key: string,
  message: string,
): Result<number[], string> =>
  parseResult(
    repeatedParam(PositiveIntSchema, message),
    toSearchParams(source).getAll(key),
  );

/** Read query parameters against a schema whose fields declare fallbacks
 *  (such as `paramOr`) and return the parsed values directly. */
export const readSearchParams = <Out>(
  source: ParamSource,
  schema: ParamSchema<Out>,
): Out => v.parse(schema, paramLists(source));

/** The standard pick-from-list refusal message for a labelled control. */
export const pickListError = (labelKey: string): string =>
  t("fields.validation.pick_from_list", { label: t(labelKey) });

/** A repeated list of positive ids that answers with the standard
 *  pick-from-list message when any submitted value is not a positive id. */
export const pickListIdsParam = (
  labelKey: string,
): v.GenericSchema<string[] | undefined, number[]> =>
  repeatedParam(PositiveIntSchema, pickListError(labelKey));

/** Validate a parameter with `schema` when `shown` is true, or refuse any
 *  submitted value as an unshown field and yield `undefined` when false. */
export const whenFieldShown = <Out>(
  shown: boolean,
  schema: ParamFieldSchema<Out>,
): ParamFieldSchema<Out | undefined> =>
  shown
    ? schema
    : v.pipe(
        ParamValuesSchema,
        v.check(
          (values) => values.length === 0,
          t("fields.validation.unshown_field"),
        ),
        v.transform(() => undefined),
      );
