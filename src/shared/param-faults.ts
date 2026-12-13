// effects: pure
/**
 * A refused value that more than one door reads with one parser.
 *
 * A fault holds a code, the name of the thing that was refused, and the rule
 * in API words. It holds no sentence. Each door writes its own sentence from
 * the fault: the API with `apiFaultText`, a page from the code. A page thus
 * cannot print the words of the API.
 */

/** One refused value: a code, the name of the thing, and the API rule. */
export type ParamFault<Code extends string = string> = {
  readonly apiRule: string;
  readonly code: Code;
  readonly param: string;
};

/** A refused value, from its code, its name, and the rule in API words. */
export const paramFault = <Code extends string>(
  code: Code,
  param: string,
  apiRule: string,
): ParamFault<Code> => ({ apiRule, code, param });

/** The sentence for an API caller, in the names of the parameters. A fault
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
