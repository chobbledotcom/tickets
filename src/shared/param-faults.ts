// effects: pure
/**
 * Query parameters that an API route and a page read with one parser.
 *
 * A fault holds a code, the parameter, and the rule in API words. It holds no
 * sentence. Each door writes its own sentence from the fault: the API with
 * `apiFaultText`, a page with `pageFaultText`. A page thus cannot print the
 * words of the API.
 */

import * as v from "valibot";
import { t } from "#i18n";
import {
  errorResult,
  okResult,
  parseEach,
  type Result,
} from "#shared/result.ts";
import { blankOr } from "#shared/validation/string.ts";

/** One refused query parameter. */
export type ParamFault<Code extends string = string> = {
  readonly apiRule: string;
  readonly code: Code;
  readonly param: string;
};

export const paramFault = <Code extends string>(
  code: Code,
  param: string,
  apiRule: string,
): ParamFault<Code> => ({ apiRule, code, param });

/** The sentence for an API caller, in the names of the query parameters. A fault
 *  with no parameter names no subject, so its rule is the whole sentence. */
export const apiFaultText = (fault: ParamFault): string =>
  [fault.param, fault.apiRule].filter((part) => part !== "").join(" ");

/** What a parser refuses with: a fault that its reader words, or words that
 *  are already right for a person (a catalog message). The reader decides
 *  which sentence to write. */
export type Refusal<Code extends string = string> = ParamFault<Code> | string;

/** The sentence an API caller reads for either kind of refusal. */
export const refusalText = (refusal: Refusal): string =>
  typeof refusal === "string" ? refusal : apiFaultText(refusal);

/** The words of a page for the faults of one set of parameters. `messageKeys`
 *  names a catalog sentence for every code. Each sentence takes `{field}`,
 *  the label of the control of the parameter. `looseLabelKey` labels a
 *  parameter with no control. */
export type PageFaultWords<Code extends string> = {
  readonly labelKeys: Readonly<Record<string, string>>;
  readonly looseLabelKey: string;
  readonly messageKeys: Readonly<Record<Code, string>>;
  readonly values: Readonly<Record<string, unknown>>;
};

/** The label of the control of one parameter. */
export const paramLabel =
  (words: Pick<PageFaultWords<never>, "labelKeys" | "looseLabelKey">) =>
  (param: string): string =>
    t(words.labelKeys[param] ?? words.looseLabelKey);

/** The sentence a person reads for one fault, in the words of the page. */
export const pageFaultText =
  <Code extends string>(words: PageFaultWords<Code>) =>
  (fault: ParamFault<Code>): string =>
    t(words.messageKeys[fault.code], {
      ...words.values,
      field: paramLabel(words)(fault.param),
    });

/** How to read one parameter: its schema, and the code and the API rule of
 *  the fault when the schema refuses the value. */
export type ParamSpec<Value, Code extends string = "choice"> = {
  readonly apiRule: string;
  readonly code: Code;
  readonly schema: v.GenericSchema<string[], Value>;
};

export const paramSpec = <Value>(
  schema: v.GenericSchema<string[], Value>,
  apiRule: string,
): ParamSpec<Value> => ({ apiRule, code: "choice", schema });

/** The same spec with another fault code. */
export const codedAs =
  <Code extends string>(code: Code) =>
  <Value>(spec: ParamSpec<Value, string>): ParamSpec<Value, Code> => ({
    ...spec,
    code,
  });

/** A parameter that can appear at most once, trimmed. */
export const SingleTextParamSchema = v.pipe(
  v.array(v.string()),
  v.maxLength(1),
  v.transform((values) => (values[0] ?? "").trim()),
);

/** One single-value parameter that must hold a value. */
export const requiredSingle = <Value>(
  schema: v.GenericSchema<string, Value>,
  apiRule: string,
): ParamSpec<Value> =>
  paramSpec(v.pipe(SingleTextParamSchema, schema), apiRule);

/** One single-value parameter. A blank value reads as `blank`. */
export const singleOr = <Value, Blank>(
  schema: v.GenericSchema<string, Value>,
  apiRule: string,
  blank: Blank,
): ParamSpec<Value | Blank> => requiredSingle(blankOr(schema, blank), apiRule);

type StringPicklist<Option extends string = string> = v.PicklistSchema<
  readonly Option[],
  undefined
>;

/** The API rule of a parameter that takes one option of a list. */
export const oneOfRule = (schema: StringPicklist): string =>
  `must be one of: ${schema.options.join(", ")}`;

/** One single-value parameter that takes an option of a list. A blank value
 *  reads as `blank`. */
export const picklistOr = <Option extends string, Blank>(
  schema: StringPicklist<Option>,
  blank: Blank,
): ParamSpec<Option | Blank> =>
  singleOr(
    v.custom<Option>((raw) => v.is(schema, raw)),
    oneOfRule(schema),
    blank,
  );

/** Read one parameter. A parameter that appears twice is always a fault. */
export const readParam = <Value, Code extends string>(
  params: URLSearchParams,
  param: string,
  spec: ParamSpec<Value, Code>,
): Result<Value, ParamFault<Code | "repeated">> => {
  const result = v.safeParse(spec.schema, params.getAll(param), {
    abortPipeEarly: true,
  });
  if (result.success) return okResult(result.output);
  const [firstIssue] = result.issues;
  return errorResult(
    firstIssue.type === "max_length" && Array.isArray(firstIssue.input)
      ? paramFault("repeated", param, "must appear once")
      : paramFault(spec.code, param, spec.apiRule),
  );
};

/** A named table of query parameter specs, checked in declaration order. */
type ParamSpecMap = Readonly<Record<string, ParamSpec<unknown, string>>>;

/** The typed record that reading a {@link ParamSpecMap} produces. */
type ParsedParams<Specs extends ParamSpecMap> = {
  [Key in keyof Specs]: Specs[Key] extends ParamSpec<infer Value, string>
    ? Value
    : never;
};

/** Every fault code a {@link ParamSpecMap} can raise. */
type ParamFaultOf<Specs extends ParamSpecMap> =
  | "repeated"
  | {
      [Key in keyof Specs]: Specs[Key] extends ParamSpec<unknown, infer Code>
        ? Code
        : never;
    }[keyof Specs];

/** Read a record of query parameters in order, stopping at the first fault.
 *  Each spec receives the full `params.getAll(name)` list, so multi-value
 *  parameters stay intact while single-value specs reject repeats. */
export const readParams = <Specs extends ParamSpecMap>(
  params: URLSearchParams,
  specs: Specs,
): Result<ParsedParams<Specs>, ParamFault<ParamFaultOf<Specs>>> => {
  const entries = parseEach(
    ([name, spec]: [string, ParamSpec<unknown, string>]) => {
      const read = readParam(params, name, spec);
      return read.ok ? okResult([name, read.value] as const) : read;
    },
  )(Object.entries(specs));
  return entries.ok
    ? okResult(Object.fromEntries(entries.value) as ParsedParams<Specs>)
    : (entries as Result<never, ParamFault<ParamFaultOf<Specs>>>);
};

/** Read query parameters for an API route and format any fault as API text. */
export const readApiParams =
  <Specs extends ParamSpecMap>(specs: Specs) =>
  (params: URLSearchParams): Result<ParsedParams<Specs>> => {
    const parsed = readParams(params, specs);
    return parsed.ok ? parsed : errorResult(apiFaultText(parsed.error));
  };
