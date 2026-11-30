/**
 * One shell behind every registry check: read the registry, run the record
 * step that `--update` asks for, run the check against the state that
 * survives, and hold the registry to the merge base on `origin/main`.
 */

import { join } from "@std/path";
import * as v from "valibot";
import type { CheckOutput } from "#scripts/check-report.ts";
import {
  COUNTS_SCHEMA,
  type Counts,
  type CountsCheck,
  countsRose,
  type Registry,
} from "#scripts/check-runner.ts";
import { fileAtRevision } from "#scripts/file-at-revision.ts";
import { mergeBaseCheckExit } from "#scripts/merge-base-check.ts";
import { mergeBaseOrThrow, type RunCommand } from "#scripts/precommit/git.ts";
import { readJsonOrThrow, writeJsonFile } from "#scripts/read-json.ts";
import { guardFindings } from "./merge-base.ts";
import { REGISTRIES, type RegistryName } from "./registries.ts";

/** The state each registry shape holds: one count per path, or one count per
 * key inside each path. */
interface ShapeState {
  flat: Counts;
  keyed: Registry;
}

/** The shape of one registry file. */
export type RegistryShape = keyof ShapeState;

/** How one shape reads from disk, and how it lays out as one count per
 * entry. */
interface ShapeRules<State> {
  flatten: (state: State) => Counts;
  schema: v.GenericSchema<unknown, State>;
}

/** The entries of one path in a keyed registry, one per key. */
const pathEntries = (
  path: string,
  counts: Counts,
): (readonly [string, number])[] =>
  Object.entries(counts).map(([key, count]) => [`${path} (${key})`, count]);

/** A keyed registry as one count per path and key. */
const flattenRegistry = (registry: Registry): Counts =>
  Object.fromEntries(
    Object.entries(registry).flatMap(([path, counts]) =>
      pathEntries(path, counts),
    ),
  );

/** The shape a keyed registry file holds: one entry per path. */
const REGISTRY_SCHEMA = v.record(v.string(), COUNTS_SCHEMA);

const SHAPES: { [S in RegistryShape]: ShapeRules<ShapeState[S]> } = {
  flat: { flatten: (counts) => counts, schema: COUNTS_SCHEMA },
  keyed: { flatten: flattenRegistry, schema: REGISTRY_SCHEMA },
};

/** One registry check: the shape of its registry, the state the tree holds
 * now, and its run against the accepted state. */
export interface Ratchet<S extends RegistryShape> {
  fresh(): Promise<ShapeState[S]>;
  /** The registry this ratchet serves. */
  name: RegistryName;
  run(accepted: ShapeState[S], output: CheckOutput): Promise<number>;
  shape: S;
}

/** A registry check of any shape. */
export type AnyRatchet = { [S in RegistryShape]: Ratchet<S> }[RegistryShape];

/** Where one run reads and reports: the command line, the output, the
 * repository root, and the git runner that finds the merge base. */
export interface RatchetIo {
  args: readonly string[];
  output: CheckOutput;
  root: string;
  run: RunCommand;
}

/** The error a contributor meets for the retired `--seed` flag. */
const SEED_ERROR =
  "The --seed flag is gone. A registry only falls. Use --update after a fix, " +
  "or change the registry in a reviewed commit.";

/** Whether the command line asks to record a step. The retired `--seed` is
 * refused loudly. */
const updateRequested = (args: readonly string[]): boolean => {
  if (args.includes("--seed")) throw new Error(SEED_ERROR);
  return args.includes("--update");
};

/**
 * The record step. Without `--update` it changes nothing. Otherwise it builds
 * the fresh state, records it at `path` when nothing rose, and answers what
 * the check must now compare against: the recorded state when a rise was
 * refused, so the run that follows names the rise for what it is.
 */
const recordedState = async <State>(
  path: string,
  update: boolean,
  recorded: State,
  fresh: () => Promise<State>,
  flatten: (state: State) => Counts,
): Promise<State> => {
  if (!update) return recorded;
  const freshState = await fresh();
  if (countsRose(flatten(recorded), flatten(freshState))) return recorded;
  await writeJsonFile(path, freshState);
  return freshState;
};

/** The registry at the merge base as one count per entry, or undefined when
 * the base holds no registry. */
const baseCounts = async <State>(
  rules: ShapeRules<State>,
  relative: string,
  run: RunCommand,
  mergeBase: string,
): Promise<Counts | undefined> => {
  const text = await fileAtRevision(run, mergeBase, relative);
  if (text === undefined) return;
  return rules.flatten(v.parse(rules.schema, JSON.parse(text)));
};

/** Run one registry check and its merge-base guard, and return the process
 * exit code. Both report. The check's own failure takes the exit code. */
export const ratchetExit = async <S extends RegistryShape>(
  name: RegistryName,
  ratchet: Ratchet<S>,
  io: RatchetIo,
): Promise<number> => {
  if (ratchet.name !== name) {
    throw new Error(
      `The ${name} ratchet received the ${ratchet.name} ratchet.`,
    );
  }
  const rules: ShapeRules<ShapeState[S]> = SHAPES[ratchet.shape];
  const entry = REGISTRIES[name];
  const relative = entry.file;
  const path = join(io.root, relative);
  const update = updateRequested(io.args);
  const recorded = await readJsonOrThrow(path, rules.schema);
  const mergeBase = await mergeBaseOrThrow(io.run, `${name} ratchet`);
  const accepted = await recordedState(
    path,
    update,
    recorded,
    () => ratchet.fresh(),
    rules.flatten,
  );
  const checkCode = await ratchet.run(accepted, io.output);
  const now = rules.flatten(accepted);
  const guardCode = await mergeBaseCheckExit<Counts | undefined>(
    mergeBase,
    {
      findings: (base) => guardFindings(base, now, entry),
      readBase: (run, base) => baseCounts(rules, relative, run, base),
      words: {
        guide: entry.guide,
        noun: `${name}-ratchet`,
        success: `No entry in ${relative} holds more ${entry.unit} than the merge base on origin/main.`,
      },
    },
    io.run,
    io.output,
  );
  return checkCode === 0 ? guardCode : checkCode;
};

/** A flat registry check over `roots`: its fresh counts and its run both read
 * the same trees. */
export const countsRatchet = (
  name: RegistryName,
  roots: readonly string[],
  fresh: (roots: readonly string[]) => Promise<Counts>,
  run: CountsCheck,
): Ratchet<"flat"> => ({
  fresh: () => fresh(roots),
  name,
  run: (accepted, output) => run(roots, accepted, output),
  shape: "flat",
});
