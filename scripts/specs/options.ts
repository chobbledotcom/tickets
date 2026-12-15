import { iterateUntil } from "#fp";
import { splitFlagValues } from "#scripts/flag-values.ts";
import { extractNameFilter } from "#scripts/name-filter.ts";
import { isFeaturePath, isSpecPath } from "./paths.ts";

export interface SpecCliOptions {
  paths: string[];
  tags?: string;
}

export interface FocusedTargets {
  specPaths: string[];
  tags?: string;
  testArgs: string[];
}

/** A name filter selects direct Deno tests; a Feature has no test name to
 * match, so a filtered focused run skips the stories. */
export const shouldRunFocusedSpecs = (targets: FocusedTargets): boolean =>
  (targets.specPaths.length > 0 || targets.tags !== undefined) &&
  extractNameFilter(targets.testArgs).nameFilter === undefined;

interface SpecSelection {
  paths?: readonly string[];
  tags?: string;
}

export const shouldCheckUnusedSteps = (selection: SpecSelection): boolean =>
  selection.paths === undefined && selection.tags === undefined;

const tagExpression = (value: string | undefined): string => {
  if (!value || value.startsWith("--")) {
    throw new Error("--tags needs a tag expression");
  }
  return value;
};

const DIRECT_OPTIONS_WITH_VALUES = new Set([
  "--cert",
  "--conditions",
  "--config",
  "--ext",
  "--filter",
  "--import-map",
  "--junit-path",
  "--location",
  "--lock",
  "--minimum-dependency-age",
  "--preload",
  "--reporter",
  "--seed",
  "-c",
]);

const directArgumentCount = (args: string[], index: number): number => {
  const arg = args[index]!;
  if (arg === "--") return args.length - index;
  if (!arg.startsWith("-")) return 0;
  if (!DIRECT_OPTIONS_WITH_VALUES.has(arg)) return 1;
  const value = args[index + 1];
  return value !== undefined && !value.startsWith("--") ? 2 : 1;
};

export const parseSpecArgs = (args: string[]): SpecCliOptions => {
  const { rest, values } = splitFlagValues(args, "--tags");
  const unknown = rest.find((value) => value.startsWith("--"));
  if (unknown) throw new Error(`Unknown specs option ${unknown}`);
  // Every occurrence is checked, and like repeated flags anywhere, the last wins.
  const tags = values.map(tagExpression).at(-1);
  return { paths: rest, ...(tags === undefined ? {} : { tags }) };
};

interface TargetScanState {
  index: number;
  specPaths: string[];
  tags: string | undefined;
  testArgs: string[];
}

const nextTargetState = (
  args: string[],
  state: TargetScanState,
): TargetScanState => {
  const { index, specPaths, testArgs } = state;
  const arg = args[index]!;
  if (arg === "--tags") {
    return {
      ...state,
      index: index + 2,
      tags: tagExpression(args[index + 1]),
    };
  }
  const directCount = directArgumentCount(args, index);
  if (directCount > 0) {
    return {
      ...state,
      index: index + directCount,
      testArgs: [...testArgs, ...args.slice(index, index + directCount)],
    };
  }
  if (isFeaturePath(arg) || isSpecPath(arg)) {
    return {
      ...state,
      index: index + 1,
      specPaths: [...specPaths, arg],
    };
  }
  return {
    ...state,
    index: index + 1,
    testArgs: [...testArgs, arg],
  };
};

export const focusedTargets = (args: string[]): FocusedTargets =>
  iterateUntil<TargetScanState, FocusedTargets>(
    { index: 0, specPaths: [], tags: undefined, testArgs: [] },
    (state) =>
      state.index >= args.length
        ? {
            done: true,
            value: {
              specPaths: state.specPaths,
              testArgs: state.testArgs,
              ...(state.tags === undefined ? {} : { tags: state.tags }),
            },
          }
        : { done: false, next: nextTargetState(args, state) },
  );
