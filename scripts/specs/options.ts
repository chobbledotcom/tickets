import { validateFlagValue } from "#scripts/flag-values.ts";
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

type TaggedPiece<Kind extends string> = {
  kind: Kind | "tags";
  values: string[];
};

/** Scan args left-to-right, validating every `--tags` option where it appears. */
const scanTaggedArgs = <Kind extends string>(
  args: string[],
  readOther: (
    args: string[],
    index: number,
    arg: string,
  ) => { next: number; value: TaggedPiece<Kind> },
): {
  tagFields: { tags?: string };
  valuesOf: (kind: Kind) => string[];
} => {
  const pieces = unfold<number, TaggedPiece<Kind>>(0, (index) => {
    const arg = args[index];
    if (arg === undefined) return null;
    if (arg === "--tags") {
      return {
        next: index + 2,
        value: {
          kind: "tags",
          values: [validateFlagValue(args[index + 1], TAGS_ERROR)],
        },
      };
    }
    return readOther(args, index, arg);
  });
  const valuesOf = (kind: Kind | "tags"): string[] =>
    pieces.flatMap((piece) => (piece.kind === kind ? piece.values : []));
  // Like repeated flags anywhere, the last --tags value wins.
  const tags = valuesOf("tags").at(-1);
  return {
    tagFields: tags === undefined ? {} : { tags },
    valuesOf: (kind) => valuesOf(kind),
  };
};

export const parseSpecArgs = (args: string[]): SpecCliOptions => {
  const { tagFields, valuesOf } = scanTaggedArgs<"path">(
    args,
    (_all, index, arg) => {
      if (arg.startsWith("--")) throw new Error(`Unknown specs option ${arg}`);
      return { next: index + 1, value: { kind: "path", values: [arg] } };
    },
  );
  return { ...tagFields, paths: valuesOf("path") };
};

export const focusedTargets = (args: string[]): FocusedTargets => {
  const { tagFields, valuesOf } = scanTaggedArgs<"spec" | "test">(
    args,
    (all, index, arg) => {
      const directCount = directArgumentCount(all, index);
      if (directCount > 0) {
        return {
          next: index + directCount,
          value: {
            kind: "test",
            values: all.slice(index, index + directCount),
          },
        };
      }
      return {
        next: index + 1,
        value: {
          kind: isFeaturePath(arg) || isSpecPath(arg) ? "spec" : "test",
          values: [arg],
        },
      };
    },
  );
  return {
    ...tagFields,
    specPaths: valuesOf("spec"),
    testArgs: valuesOf("test"),
  };
};
