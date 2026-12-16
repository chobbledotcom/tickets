import {
  requireFlagValues,
  splitFlagValues,
  validateFlagValue,
} from "#scripts/flag-values.ts";
import { unfold } from "#scripts/fp.ts";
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

const TAGS_ERROR = "--tags needs a tag expression";

const tagExpression = (value: string | undefined): string =>
  validateFlagValue(value, TAGS_ERROR);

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
  const { rest } = splitFlagValues(args, "--tags");
  const unknown = rest.find((value) => value.startsWith("--"));
  if (unknown) throw new Error(`Unknown specs option ${unknown}`);
  // Every occurrence is checked, and like repeated flags anywhere, the last wins.
  const { values } = requireFlagValues(args, "--tags", TAGS_ERROR);
  const tags = values.at(-1);
  return { paths: rest, ...(tags === undefined ? {} : { tags }) };
};

type TargetPiece =
  | { kind: "spec"; values: string[] }
  | { kind: "tags"; values: string[] }
  | { kind: "test"; values: string[] };

const readTargetPiece = (
  args: string[],
  index: number,
): { next: number; value: TargetPiece } => {
  const arg = args[index]!;
  if (arg === "--tags") {
    return {
      next: index + 2,
      value: { kind: "tags", values: [tagExpression(args[index + 1])] },
    };
  }
  const directCount = directArgumentCount(args, index);
  if (directCount > 0) {
    return {
      next: index + directCount,
      value: { kind: "test", values: args.slice(index, index + directCount) },
    };
  }
  if (isFeaturePath(arg) || isSpecPath(arg)) {
    return { next: index + 1, value: { kind: "spec", values: [arg] } };
  }
  return { next: index + 1, value: { kind: "test", values: [arg] } };
};

export const focusedTargets = (args: string[]): FocusedTargets => {
  const pieces = unfold(0, (index) =>
    index >= args.length ? null : readTargetPiece(args, index),
  );
  const valuesOf = (kind: TargetPiece["kind"]): string[] =>
    pieces.flatMap((piece) => (piece.kind === kind ? piece.values : []));
  const tags = valuesOf("tags").at(-1);
  return {
    specPaths: valuesOf("spec"),
    testArgs: valuesOf("test"),
    ...(tags === undefined ? {} : { tags }),
  };
};
