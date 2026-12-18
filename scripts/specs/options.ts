import { validateFlagValue } from "#scripts/flag-values.ts";
import { unfold } from "#scripts/fp.ts";
import { extractNameFilter } from "#scripts/name-filter.ts";
import { isFeaturePath, isSpecPath } from "./paths.ts";

export interface SpecCliOptions {
  coverage?: boolean;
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

export interface SpecSelection {
  paths?: string[];
  tags?: string;
}

/** Build RunSpecsOptions fields from parsed paths and an optional tag expression. */
export const specRunOptions = (
  paths: string[],
  tags?: string,
): SpecSelection => ({
  ...(paths.length > 0 ? { paths } : {}),
  ...(tags === undefined ? {} : { tags }),
});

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
const parseTaggedArgs =
  <Kind extends string, Result>(
    readOther: (
      args: string[],
      index: number,
      arg: string,
    ) => { next: number; value: TaggedPiece<Kind> },
    build: (
      tagFields: { tags?: string },
      valuesOf: (kind: Kind) => string[],
      pieces: readonly TaggedPiece<Kind>[],
    ) => Result,
  ) =>
  (args: string[]): Result => {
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
    return build(
      tags === undefined ? {} : { tags },
      (kind) => valuesOf(kind),
      pieces,
    );
  };

const singlePiece = <Kind extends string>(
  index: number,
  kind: Kind,
  value: string,
): { next: number; value: TaggedPiece<Kind> } => ({
  next: index + 1,
  value: { kind, values: [value] },
});

export const parseSpecArgs: (args: string[]) => SpecCliOptions =
  parseTaggedArgs<"coverage" | "path", SpecCliOptions>(
    (_all, index, arg) => {
      if (arg === "--coverage") return singlePiece(index, "coverage", "1");
      if (arg.startsWith("-")) throw new Error(`Unknown specs option ${arg}`);
      if (arg.length === 0) throw new Error("Spec path must not be empty");
      return singlePiece(index, "path", arg);
    },
    (tagFields, valuesOf) => ({
      ...(valuesOf("coverage").length > 0 ? { coverage: true } : {}),
      ...tagFields,
      paths: valuesOf("path"),
    }),
  );

export const focusedTargets: (args: string[]) => FocusedTargets =
  parseTaggedArgs<"directFlag" | "directPath" | "spec", FocusedTargets>(
    (all, index, arg) => {
      const directCount = directArgumentCount(all, index);
      if (directCount > 0) {
        return {
          next: index + directCount,
          value: {
            kind: "directFlag",
            values: all.slice(index, index + directCount),
          },
        };
      }
      return singlePiece(
        index,
        isFeaturePath(arg) || isSpecPath(arg) ? "spec" : "directPath",
        arg,
      );
    },
    (tagFields, valuesOf, pieces) => {
      const specPaths = valuesOf("spec");
      const directPaths = valuesOf("directPath");
      const directFlags = valuesOf("directFlag");
      const hasSpecs = specPaths.length > 0 || tagFields.tags !== undefined;
      if (hasSpecs && directFlags.length > 0 && directPaths.length === 0) {
        throw new Error(
          "Direct deno test options require a direct test path when paired with Feature paths or --tags (use --tags to filter Cucumber stories)",
        );
      }
      const testArgs = pieces.flatMap((piece) =>
        piece.kind === "directFlag" || piece.kind === "directPath"
          ? piece.values
          : [],
      );
      return { ...tagFields, specPaths, testArgs };
    },
  );
