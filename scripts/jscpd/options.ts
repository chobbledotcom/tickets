/**
 * The arguments one cpd scan reads: `--config` (forwarded to jscpd), optional
 * `--focus-tree` (kept by the wrapper for cross-tree scans), and every other
 * argument forwarded straight to jscpd.
 */

import { requireValue } from "#shared/required-value.ts";

/** What one scan run does. */
export interface ScanOptions {
  /** The arguments to hand jscpd, with wrapper-only flags removed. */
  args: string[];
  /** The scan config, named by `--config`. */
  config: string;
  /** Optional tree prefix that at least one side of a clone pair must sit under,
   * so a cross-tree scan (e.g. `src` + `test/test-utils`) does not recount pairs
   * whose both sides belong to `src/`. */
  focusTree: string | undefined;
}

/** One wrapper flag that names a value, the noun the value must be, and
 * whether jscpd reads the flag too. */
interface FlagSpec {
  forwards: boolean;
  name: string;
  noun: string;
}

/** The flag that names the config, the one value flag that jscpd reads. */
const CONFIG_NAME = "--config";

/** Restricts reported pairs to those touching this tree prefix. */
const FOCUS_TREE_NAME = "--focus-tree";

/** The wrapper's flags that name a value. The config goes to jscpd as well. */
const VALUE_FLAGS: readonly FlagSpec[] = [
  { forwards: true, name: CONFIG_NAME, noun: "path" },
  { forwards: false, name: FOCUS_TREE_NAME, noun: "path" },
];

/** Whether `arg` is `spec` or the joined `--flag=value` form of it. */
const isFlag = (arg: string, { name }: FlagSpec): boolean =>
  arg === name || arg.startsWith(`${name}=`);

/** One flag's value, and how many arguments it took. */
interface FlagValue {
  consumed: number;
  value: string;
}

/** One flag's value. A value that is empty, or that starts with `-`, is
 * another flag in the value's place, so it fails loudly. */
const checkedValue = ({ name, noun }: FlagSpec, value: string): string => {
  if (value === "" || value.startsWith("-")) {
    throw new Error(`${name} needs a ${noun}.`);
  }
  return value;
};

/** The value one `--flag <value>` or `--flag=<value>` argument names. A flag
 * that names no value fails loudly. */
const valueFlag = (
  spec: FlagSpec,
  arg: string,
  next: string | undefined,
): FlagValue =>
  arg === spec.name
    ? {
        consumed: 2,
        value: checkedValue(
          spec,
          requireValue(next, `${spec.name} needs a ${spec.noun}.`),
        ),
      }
    : {
        consumed: 1,
        value: checkedValue(spec, arg.slice(spec.name.length + 1)),
      };

/** The options of one scan, read from `input`, and the jscpd arguments that
 * remain. A flag that names no value fails loudly, and so does a run that
 * names no config. */
export const scanOptions = (input: readonly string[]): ScanOptions => {
  const args: string[] = [];
  const named = new Map<string, string>();
  let index = 0;
  while (index < input.length) {
    const arg = requireValue(input[index], "A cpd argument is missing.");
    const spec = VALUE_FLAGS.find((value) => isFlag(arg, value));
    if (spec === undefined) {
      args.push(arg);
      index += 1;
      continue;
    }
    const read = valueFlag(spec, arg, input[index + 1]);
    named.set(spec.name, read.value);
    if (spec.forwards) args.push(spec.name, read.value);
    index += read.consumed;
  }
  const config = named.get(CONFIG_NAME);
  if (config === undefined) {
    throw new Error("scripts/cpd.ts needs --config <file>");
  }
  return {
    args,
    config,
    focusTree: named.get(FOCUS_TREE_NAME),
  };
};
